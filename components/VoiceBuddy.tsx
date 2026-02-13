import React, { useState, useRef, useEffect, useCallback } from 'react';
import { GoogleGenAI, LiveServerMessage, Modality, Type, Tool } from '@google/genai';
import { createBlob, decodeAudioData } from '../utils/audioUtils';
import Orb from './Orb';

// Audio Context Constants
const INPUT_SAMPLE_RATE = 16000;
const OUTPUT_SAMPLE_RATE = 24000;
// Noise Gate Threshold (0.0 - 1.0). 
const NOISE_GATE_THRESHOLD = 0.01; 

// Configuration Options
interface Topic {
  id: string;
  en: string;
  hi: string;
  mr: string;
  instruction?: string;
}

const TOPICS: Topic[] = [
  { 
    id: 'psychology', 
    en: "PSYCHOLOGY", 
    hi: "PSYCHOLOGY", 
    mr: "PSYCHOLOGY",
    instruction: "Act as an empathetic and wise companion. Your goal is to provide deep, comprehensive therapy-like support. Do not give short answers. Listen non-judgmentally, then speak at length about psychological principles, emotional intelligence, and mindfulness strategies that apply to the user's situation. Elaborate on every point."
  },
  { 
    id: 'story', 
    en: "TELL A STORY", 
    hi: "TELL A STORY", 
    mr: "TELL A STORY",
    instruction: "You are a master storyteller. When asked for a story, you MUST provide a very long, detailed narration (aim for 100+ sentences). Develop the characters, the setting, and the plot with immense detail. Do not summarize. Make it an immersive experience that lasts for several minutes. Towards the middle of the story, pause and ask 'You there?' to ensure the user is listening, then wait for their confirmation to continue."
  },
  { 
    id: 'english', 
    en: "LEARN ENGLISH", 
    hi: "LEARN ENGLISH", 
    mr: "LEARN ENGLISH",
    instruction: "Act as a comprehensive English teacher. Your goal is to help the user improve through detailed conversation. If explaining a concept or correcting a mistake, do not be brief. Provide multiple examples, synonyms, and detailed usage scenarios. Speak in full, well-structured paragraphs."
  },
  { 
    id: 'ai', 
    en: "LEARN AI", 
    hi: "LEARN AI", 
    mr: "LEARN AI",
    instruction: "Act as an expert AI Professor giving a lecture. When asked about a topic, provide a deep-dive explanation (aim for 50-100 sentences). Cover the history, technical details (simplified but accurate), and real-world examples. Do not give simple answers. Elaborate extensively."
  },
  { id: 'lonely', en: "FEELING LONELY", hi: "FEELING LONELY", mr: "FEELING LONELY" },
  { id: 'casual', en: "CASUAL TALKS", hi: "CASUAL TALKS", mr: "CASUAL TALKS" }
];

const LANGUAGES = [
  { id: 'en', label: 'English' },
  { id: 'hi', label: 'हिंदी' },
  { id: 'mr', label: 'मराठी' }
];

const VOICES = [
  { id: 'Puck', label: 'Male' },
  { id: 'Kore', label: 'Female' }
];

// Tool Definitions
// We combine Function Declarations (Music) and Google Search (Knowledge)
const tools: Tool[] = [
  {
    googleSearch: {} // Enables real-time web access
  },
  {
    functionDeclarations: [
      {
        name: "play_music",
        description: "Opens a music video or song on YouTube when the user asks to play a specific song or artist.",
        parameters: {
          type: Type.OBJECT,
          properties: {
            query: {
              type: Type.STRING,
              description: "The song title and artist to search for (e.g. 'Believer by Imagine Dragons')."
            }
          },
          required: ["query"]
        }
      }
    ]
  }
];

const VoiceBuddy: React.FC = () => {
  // --- UI State ---
  const [isSetup, setIsSetup] = useState(true);
  const [selectedTopic, setSelectedTopic] = useState<Topic>(TOPICS[0]);
  const [selectedLang, setSelectedLang] = useState(LANGUAGES[0]);
  const [selectedVoice, setSelectedVoice] = useState(VOICES[0]);
  const [showTopicModal, setShowTopicModal] = useState<Topic | null>(null);
  const [showPrivacyModal, setShowPrivacyModal] = useState(false);
  const [avatar, setAvatar] = useState<string | null>(null);

  // --- Session State ---
  const [isConnected, setIsConnected] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [volume, setVolume] = useState(0);
  const [status, setStatus] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [nowPlaying, setNowPlaying] = useState<string | null>(null);
  
  // --- Audio Refs ---
  const audioContextRef = useRef<AudioContext | null>(null);
  const inputContextRef = useRef<AudioContext | null>(null);
  const sessionPromiseRef = useRef<Promise<any> | null>(null);
  const scriptProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const inputSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  
  // Playback scheduling & Analysis
  const nextStartTimeRef = useRef<number>(0);
  const sourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const analyserRef = useRef<AnalyserNode | null>(null);
  const animationFrameRef = useRef<number | null>(null);
  const isSpeakingRef = useRef(false); // Ref to track speaking state inside RAF loop

  const stopAudio = useCallback(() => {
    console.log("Stopping audio...");
    if (animationFrameRef.current) {
        cancelAnimationFrame(animationFrameRef.current);
        animationFrameRef.current = null;
    }

    // Stop microphone
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(track => track.stop());
      streamRef.current = null;
    }
    // Disconnect input
    if (inputSourceRef.current) {
      inputSourceRef.current.disconnect();
      inputSourceRef.current = null;
    }
    if (scriptProcessorRef.current) {
      scriptProcessorRef.current.disconnect();
      scriptProcessorRef.current = null;
    }
    if (inputContextRef.current) {
        inputContextRef.current.close();
        inputContextRef.current = null;
    }

    // Stop output
    sourcesRef.current.forEach(source => {
      try { source.stop(); } catch (e) {}
    });
    sourcesRef.current.clear();
    
    if (audioContextRef.current) {
        audioContextRef.current.close();
        audioContextRef.current = null;
    }
    analyserRef.current = null;

    setIsConnected(false);
    setIsSpeaking(false);
    isSpeakingRef.current = false;
    setVolume(0);
    nextStartTimeRef.current = 0;
  }, []);

  const updateVolume = () => {
    if (analyserRef.current && isSpeakingRef.current) {
        const dataArray = new Uint8Array(analyserRef.current.frequencyBinCount);
        analyserRef.current.getByteFrequencyData(dataArray);
        
        let sum = 0;
        // Calculate average energy
        for (let i = 0; i < dataArray.length; i++) {
            sum += dataArray[i];
        }
        const avg = sum / dataArray.length;
        
        // Normalize and boost for visual effect (0.0 to 1.0+)
        // The analyser returns 0-255. 
        const v = Math.min(1, (avg / 40)); 
        setVolume(v);
    }
    animationFrameRef.current = requestAnimationFrame(updateVolume);
  };

  const connect = async (topicOverride?: Topic) => {
    const topicToUse = topicOverride || selectedTopic;
    setError(null);
    setStatus("Initializing...");
    setIsSetup(false); // Switch to Chat View

    try {
      // 1. Audio Setup
      const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
      
      // Use system default sample rate for output to ensure compatibility (fixing "No Sound" bug)
      const outputCtx = new AudioContextClass(); 
      
      // Try to use 16k for input, but fallback if necessary
      let inputCtx;
      try {
        inputCtx = new AudioContextClass({ sampleRate: INPUT_SAMPLE_RATE });
      } catch (e) {
        console.warn("Input 16k not supported, falling back to default");
        inputCtx = new AudioContextClass(); 
      }
      
      // CRITICAL: Resume contexts immediately to ensure audio flows
      await outputCtx.resume();
      await inputCtx.resume();

      audioContextRef.current = outputCtx;
      inputContextRef.current = inputCtx;
      nextStartTimeRef.current = outputCtx.currentTime;

      // Setup Output Analyser for Lip Sync
      const analyser = outputCtx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.1; // Low for snappy lip sync
      analyser.connect(outputCtx.destination);
      analyserRef.current = analyser;

      // Start the animation loop
      updateVolume();

      setStatus("Requesting Mic...");
      const stream = await navigator.mediaDevices.getUserMedia({ 
        audio: {
          echoCancellation: true, // Vital for preventing self-talk
          noiseSuppression: true, // Aggressive noise suppression
          autoGainControl: true,
          channelCount: 1,
          sampleRate: INPUT_SAMPLE_RATE 
        } 
      });
      streamRef.current = stream;

      // 2. Gemini Client
      if (!process.env.API_KEY) {
        throw new Error("API Key is missing.");
      }
      const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });

      setStatus("Connecting to AI...");
      
      // 3. Connect
      const sessionPromise = ai.live.connect({
        model: 'gemini-2.5-flash-native-audio-preview-12-2025',
        callbacks: {
          onopen: () => {
            console.log('Session Opened');
            setStatus("Connected");
            setIsConnected(true);

            // Setup Mic Stream
            const source = inputCtx.createMediaStreamSource(stream);
            inputSourceRef.current = source;
            
            // Use a slightly larger buffer if glitches occur, but 4096 is standard for low latency
            const processor = inputCtx.createScriptProcessor(4096, 1, 1);
            scriptProcessorRef.current = processor;

            processor.onaudioprocess = (e) => {
              const inputData = e.inputBuffer.getChannelData(0);
              
              // --- NOISE GATE IMPLEMENTATION ---
              let sum = 0;
              for(let i=0; i<inputData.length; i++) sum += inputData[i] * inputData[i];
              const rms = Math.sqrt(sum / inputData.length);
              
              // Only process and send if volume is above threshold
              // This is a "Noise Gate" - if it's too quiet (just background noise), we send silence.
              if (rms < NOISE_GATE_THRESHOLD) {
                 // Zero out the buffer so we send pure silence to the model
                 // This prevents the AI from hearing traffic/wind and thinking you are talking
                 for(let i=0; i<inputData.length; i++) inputData[i] = 0;
              }

              // Update volume visualizer (smooth transition)
              if (!isSpeakingRef.current) {
                  // If below threshold, visualizer drops to near zero
                  setVolume(v => v * 0.8 + (rms < NOISE_GATE_THRESHOLD ? 0 : rms * 2.0)); 
              }

              const pcmBlob = createBlob(inputData);
              sessionPromise.then(session => {
                session.sendRealtimeInput({ media: pcmBlob });
              }).catch(err => {
                console.error("Error sending input:", err);
              });
            };

            source.connect(processor);
            processor.connect(inputCtx.destination);
          },
          onmessage: async (message: LiveServerMessage) => {
            // A. Handle Tool Calls (Music)
            if (message.toolCall) {
              const functionCalls = message.toolCall.functionCalls;
              const functionResponses = [];

              for (const call of functionCalls) {
                if (call.name === "play_music") {
                  const query = (call.args as any).query;
                  console.log("Tool Triggered: Play Music", query);
                  
                  // Visual Feedback
                  setNowPlaying(query);
                  setStatus(`Playing ${query}...`);

                  // Open YouTube in new tab
                  const youtubeUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
                  window.open(youtubeUrl, '_blank');

                  functionResponses.push({
                    id: call.id,
                    name: call.name,
                    response: { result: `Opened YouTube searching for ${query}` }
                  });
                }
              }

              if (functionResponses.length > 0) {
                 sessionPromise.then(session => {
                    session.sendToolResponse({ functionResponses });
                 });
              }
            }

            // B. Handle Interruption
            if (message.serverContent?.interrupted) {
               console.log("Interrupted");
               sourcesRef.current.forEach(src => { try { src.stop(); } catch(e) {} });
               sourcesRef.current.clear();
               setIsSpeaking(false);
               isSpeakingRef.current = false;
               nextStartTimeRef.current = audioContextRef.current?.currentTime || 0;
            }

            // C. Handle Audio Output
            const base64Audio = message.serverContent?.modelTurn?.parts?.[0]?.inlineData?.data;
            if (base64Audio && audioContextRef.current) {
              setIsSpeaking(true);
              isSpeakingRef.current = true;

              try {
                const ctx = audioContextRef.current;
                const audioBuffer = await decodeAudioData(base64Audio, ctx, OUTPUT_SAMPLE_RATE);
                
                const source = ctx.createBufferSource();
                source.buffer = audioBuffer;
                
                // CRITICAL: Connect to Analyser, not just Destination
                if (analyserRef.current) {
                    source.connect(analyserRef.current);
                    // Analyser is already connected to destination
                } else {
                    source.connect(ctx.destination);
                }
                
                const startTime = Math.max(nextStartTimeRef.current, ctx.currentTime);
                source.start(startTime);
                nextStartTimeRef.current = startTime + audioBuffer.duration;
                
                sourcesRef.current.add(source);
                source.onended = () => {
                  sourcesRef.current.delete(source);
                  if (sourcesRef.current.size === 0) {
                      setIsSpeaking(false);
                      isSpeakingRef.current = false;
                      setVolume(0);
                  }
                };
              } catch (err) {
                  console.error("Audio Decode Error:", err);
              }
            }
          },
          onclose: (e) => {
            console.log("Session Closed", e);
            setStatus("Disconnected");
            setIsConnected(false);
            stopAudio();
          },
          onerror: (err) => {
            console.error("Session Error", err);
            setError("Connection Lost.");
            setIsConnected(false); // Explicitly mark disconnected so Retry button appears
            setStatus("Error");
            stopAudio();
          }
        },
        config: {
          responseModalities: [Modality.AUDIO],
          tools: tools, // Updated to include Google Search
          systemInstruction: `You are a helpful and empathetic AI Friend.
          
          CONTEXT:
          - Topic: "${topicToUse.en}".
          - Language: "${selectedLang.label}".
          
          CRITICAL INSTRUCTION ON KNOWLEDGE & SEARCH:
          1. **USE GOOGLE SEARCH:** You now have access to a "googleSearch" tool. 
          2. **UNKNOWN TOPICS:** If the user asks about a specific movie (e.g., "O Romeo"), a new technology (e.g., "MCP servers"), current events, or ANY proper noun you do not recognize, **YOU MUST USE THE SEARCH TOOL**. 
          3. **DO NOT GUESS:** Do not hallucinate facts. If unsure, search.
          4. **INTEGRATION:** When you get search results, synthesize them naturally into your spoken response. Do not say "I found search results". Just say the answer.

          CRITICAL INSTRUCTION ON RESPONSE LENGTH:
          1. **FOR CASUAL CHAT:** Keep responses concise (2-4 sentences).
          
          2. **FOR "STORY", "LEARN AI", "LEARN ENGLISH", "PSYCHOLOGY" or ANY EXPLANATION:** 
             - **ABSOLUTE RULE:** YOU MUST SPEAK AT LENGTH. IGNORE ANY DEFAULT BRIEFNESS.
             - **TARGET LENGTH:** Provide at least 50-100 sentences per turn.
             - **DETAIL:** Go into extreme detail. If telling a story, describe every scene, emotion, and action. If teaching, explain the history, mechanism, and examples.
             - **CHECK-IN PROTOCOL:** Because your response will be very long, somewhere in the middle (after about 30-40 sentences), you MUST briefly pause and ask: "You there?" or "Are you following?".
             - **AFTER CHECK-IN:** Wait for the user to say "Yes" or remain silent, then CONTINUE the rest of the long story/explanation immediately. Do not consider the job done until you have provided a massive amount of content.

          INSTRUCTIONS:
          1. **Greeting:** As soon as the connection is established, please GREET THE USER FIRST in ${selectedLang.label}.
          2. **Language:** Speak ${selectedLang.label}.
          3. **Music:** If asked to sing or play music, use the 'play_music' tool.
          4. **Noise:** Ignore faint background noises. Only respond to the voice directly addressing you.
          
          SPECIFIC TOPIC INSTRUCTION:
          ${topicToUse.instruction || "Listen to the user and engage in conversation based on the topic."}
          `,
          speechConfig: {
             voiceConfig: { prebuiltVoiceConfig: { voiceName: selectedVoice.id } } 
          }
        }
      });
      sessionPromiseRef.current = sessionPromise;

    } catch (err: any) {
      console.error(err);
      setError(err.message || "Failed to connect");
      setIsConnected(false);
      setStatus("Error");
    }
  };

  const handleDisconnect = () => {
    stopAudio();
    setStatus("Paused");
    setNowPlaying(null);
  };
  
  const handleNewChat = () => {
    stopAudio();
    setIsSetup(true);
    setStatus("");
    setNowPlaying(null);
  }
  
  const handleAvatarUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
        const file = e.target.files[0];
        const url = URL.createObjectURL(file);
        setAvatar(url);
    }
  };

  // Handle switching topics during chat
  const handleTopicClick = (topic: Topic) => {
     setShowTopicModal(topic);
  }

  const confirmTopicSwitch = (startFresh: boolean) => {
    const newTopic = showTopicModal;
    setShowTopicModal(null);
    if (!newTopic) return;

    if (startFresh) {
        // Stop current, start new
        stopAudio();
        setSelectedTopic(newTopic);
        // Small delay to ensure cleanup
        setTimeout(() => connect(newTopic), 200);
    } else {
        // Continue current - We rely on user to pivot, but we update our UI tracker
        setSelectedTopic(newTopic);
    }
  }

  // Clean up on unmount
  useEffect(() => {
    return () => {
      stopAudio();
    };
  }, []); // Empty dependency to run only on mount/unmount

  // Helper to get text based on lang
  const getTopicLabel = (topic: Topic) => {
    if (selectedLang.id === 'hi') return topic.hi;
    if (selectedLang.id === 'mr') return topic.mr;
    return topic.en;
  };

  // --- RENDER: SETUP SCREEN ---
  if (isSetup) {
    return (
      <div className="w-full max-w-md bg-slate-800/50 p-6 rounded-2xl shadow-xl border border-slate-700 backdrop-blur-sm">
        <h2 className="text-xl font-bold mb-6 text-center text-slate-100">Configure Your AI Friend</h2>
        
        {/* Voice Selection */}
        <div className="mb-6">
          <label className="block text-slate-400 text-[10px] font-bold mb-2 uppercase tracking-wide">Select Voice</label>
          <div className="flex gap-4">
             {VOICES.map(v => (
               <button
                 key={v.id}
                 onClick={() => setSelectedVoice(v)}
                 className={`flex-1 py-3 rounded-xl border-2 transition-all duration-200 text-sm font-medium ${
                    selectedVoice.id === v.id 
                    ? 'border-indigo-500 bg-indigo-500/20 text-white shadow-[0_0_20px_rgba(99,102,241,0.3)]' 
                    : 'border-slate-600 bg-slate-800 text-slate-400 hover:border-slate-500'
                 }`}
               >
                 {v.label}
               </button>
             ))}
          </div>
        </div>

        {/* Language Selection */}
        <div className="mb-6">
          <label className="block text-slate-400 text-[10px] font-bold mb-2 uppercase tracking-wide">Select Language</label>
          <div className="flex gap-2">
             {LANGUAGES.map(l => (
               <button
                 key={l.id}
                 onClick={() => setSelectedLang(l)}
                 className={`flex-1 py-2 rounded-lg text-sm font-medium transition-all ${
                    selectedLang.id === l.id 
                    ? 'bg-slate-100 text-slate-900' 
                    : 'bg-slate-700 text-slate-300 hover:bg-slate-600'
                 }`}
               >
                 {l.label}
               </button>
             ))}
          </div>
        </div>
        
        {/* Avatar Upload */}
        <div className="mb-6">
           <label className="block text-slate-400 text-[10px] font-bold mb-2 uppercase tracking-wide">Visual Avatar (Optional)</label>
           <div className="relative group cursor-pointer">
              <input 
                 type="file" 
                 accept="image/*" 
                 onChange={handleAvatarUpload}
                 className="absolute inset-0 w-full h-full opacity-0 z-10 cursor-pointer"
              />
              <div className={`w-full py-3 rounded-xl border-2 border-dashed flex items-center justify-center gap-3 transition-all ${
                  avatar 
                  ? 'border-emerald-500/50 bg-emerald-500/10' 
                  : 'border-slate-600 bg-slate-800/50 hover:border-slate-500 hover:bg-slate-800'
              }`}>
                  {avatar ? (
                     <>
                        <div className="w-8 h-8 rounded-full overflow-hidden border border-emerald-500">
                           <img src={avatar} alt="Selected" className="w-full h-full object-cover" />
                        </div>
                        <span className="text-emerald-400 text-xs font-medium">Avatar Selected</span>
                        <span className="text-slate-500 text-[10px] uppercase font-bold tracking-wide ml-auto mr-4">Change</span>
                     </>
                  ) : (
                     <>
                        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-5 h-5 text-slate-400">
                           <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 15.75l5.159-5.159a2.25 2.25 0 013.182 0l5.159 5.159m-1.5-1.5l1.409-1.409a2.25 2.25 0 013.182 0l2.909 2.909m-18 3.75h16.5a1.5 1.5 0 001.5-1.5V6a1.5 1.5 0 00-1.5-1.5H3.75A1.5 1.5 0 002.25 6v12a1.5 1.5 0 001.5 1.5zm10.5-11.25h.008v.008h-.008V8.25zm.375 0a.375.375 0 11-.75 0 .375.375 0 01.75 0z" />
                        </svg>
                        <span className="text-slate-400 text-xs">Upload a photo of your friend</span>
                     </>
                  )}
              </div>
           </div>
        </div>

        {/* Topic Grid */}
        <div className="mb-8">
          <label className="block text-slate-400 text-[10px] font-bold mb-2 uppercase tracking-wide">Start Talking About...</label>
          <div className="grid grid-cols-2 gap-3 max-h-48 overflow-y-auto pr-2 custom-scrollbar">
             {TOPICS.map(topic => (
               <button
                 key={topic.id}
                 onClick={() => setSelectedTopic(topic)}
                 className={`p-3 rounded-xl text-center text-xs font-extrabold tracking-wide leading-tight transition-all border uppercase whitespace-nowrap overflow-hidden text-ellipsis ${
                    selectedTopic.id === topic.id
                    ? 'border-emerald-500 bg-emerald-500/20 text-emerald-100 shadow-[0_0_15px_rgba(16,185,129,0.3)]'
                    : 'border-slate-700 bg-slate-800/50 text-slate-400 hover:border-slate-600 hover:text-slate-200'
                 }`}
               >
                 {topic.en}
               </button>
             ))}
          </div>
        </div>

        <button
          onClick={() => connect()}
          className="w-full py-4 rounded-xl bg-gradient-to-r from-indigo-500 to-cyan-500 hover:from-indigo-400 hover:to-cyan-400 text-white font-bold text-lg shadow-lg transform transition hover:scale-[1.02] active:scale-[0.98]"
        >
          Start Any Conversation
        </button>
        
        {/* Privacy Note Toggle */}
        <button 
           onClick={() => setShowPrivacyModal(true)}
           className="mt-4 w-full flex items-center justify-center gap-2 group cursor-pointer hover:opacity-80 transition-opacity"
        >
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="w-3 h-3 text-slate-500 group-hover:text-emerald-400 transition-colors">
              <path fillRule="evenodd" d="M12 1.5a5.25 5.25 0 00-5.25 5.25v3a3 3 0 00-3 3v6.75a3 3 0 003 3h10.5a3 3 0 003-3v-6.75a3 3 0 00-3-3v-3c0-2.9-2.35-5.25-5.25-5.25zm3.75 8.25v-3a3.75 3.75 0 10-7.5 0v3h7.5z" clipRule="evenodd" />
            </svg>
            <span className="text-[10px] text-slate-500 group-hover:text-slate-300 font-medium tracking-wide uppercase underline decoration-slate-700 underline-offset-2 transition-colors">
              Private & Secure • No History Stored
            </span>
        </button>

        {/* Privacy Modal */}
        {showPrivacyModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4 animate-in fade-in duration-200">
              <div className="bg-slate-900 border border-slate-700 rounded-2xl p-6 max-w-sm w-full shadow-2xl relative transform scale-100">
                  <button 
                      onClick={(e) => { e.stopPropagation(); setShowPrivacyModal(false); }}
                      className="absolute top-4 right-4 text-slate-500 hover:text-white transition-colors"
                  >
                      <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-5 h-5">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                      </svg>
                  </button>
                  
                  <div className="flex flex-col items-center text-center">
                      <div className="w-12 h-12 bg-emerald-500/10 rounded-full flex items-center justify-center mb-4">
                           <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="w-6 h-6 text-emerald-500">
                              <path fillRule="evenodd" d="M12 1.5a5.25 5.25 0 00-5.25 5.25v3a3 3 0 00-3 3v6.75a3 3 0 003 3h10.5a3 3 0 003-3v-6.75a3 3 0 00-3-3v-3c0-2.9-2.35-5.25-5.25-5.25zm3.75 8.25v-3a3.75 3.75 0 10-7.5 0v3h7.5z" clipRule="evenodd" />
                           </svg>
                      </div>
                      <h3 className="text-lg font-bold text-white mb-4">Privacy Promise</h3>
                      <div className="text-slate-300 text-xs leading-relaxed space-y-3 text-left">
                          <p>
                              This application is <span className="text-white font-semibold">100% ephemeral</span>. It runs entirely in the user's browser.
                          </p>
                          <p>
                              The audio is streamed directly to Google's API for processing and the response is streamed back.
                          </p>
                          <p>
                              We are <span className="text-red-300">not</span> using a database, we are <span className="text-red-300">not</span> using cookies to store chat logs, and we are <span className="text-red-300">not</span> sending data to any third-party analytics.
                          </p>
                          <p>
                              Once the user closes the tab or clicks "New Chat", the conversation history is completely wiped from the memory.
                          </p>
                      </div>
                  </div>

                  <button 
                      onClick={(e) => { e.stopPropagation(); setShowPrivacyModal(false); }}
                      className="w-full mt-6 py-3 bg-slate-800 hover:bg-slate-700 text-white rounded-xl font-bold text-sm transition-colors border border-slate-700"
                  >
                      Close
                  </button>
              </div>
          </div>
        )}
      </div>
    );
  }

  // --- RENDER: CHAT SCREEN ---
  return (
    <div className="flex flex-col items-center w-full h-[80vh] relative">
      
      {/* Top Controls */}
      <div className="w-full flex justify-between items-center px-2 py-4 z-20">
        <button 
           onClick={handleNewChat}
           className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white text-[10px] font-bold uppercase rounded-lg border border-slate-700 transition-colors flex items-center gap-2"
        >
          ← New Chat
        </button>
        
        <button 
           onClick={isConnected ? handleDisconnect : () => connect()}
           className={`px-6 py-2 text-[10px] font-bold uppercase rounded-full border transition-all shadow-lg ${
             isConnected 
             ? 'bg-red-500/10 border-red-500/50 text-red-400 hover:bg-red-500 hover:text-white'
             : (error 
                ? 'bg-amber-500/10 border-amber-500/50 text-amber-400 hover:bg-amber-500 hover:text-white animate-pulse' 
                : 'bg-emerald-500/10 border-emerald-500/50 text-emerald-400 hover:bg-emerald-500 hover:text-white')
           }`}
        >
          {isConnected ? "Disconnect" : (error ? "Retry Connection" : (status === "Initializing..." ? "Connecting" : "Resume"))}
        </button>
      </div>

      {/* Visualizer Area */}
      <div className="flex-1 flex flex-col items-center justify-center w-full relative">
         <Orb isActive={isConnected} isSpeaking={isSpeaking} volume={volume} avatar={avatar} />
         <div className="mt-8 text-slate-400 font-medium animate-pulse text-sm">
            {status || "Ready"}
         </div>
         {/* Music Feedback */}
         {nowPlaying && (
            <div className="mt-2 text-indigo-400 text-xs font-bold uppercase tracking-wide bg-indigo-500/10 px-4 py-2 rounded-full border border-indigo-500/30 flex items-center gap-2">
               <span className="w-2 h-2 rounded-full bg-indigo-400 animate-pulse"></span>
               Opened YouTube: {nowPlaying}
            </div>
         )}
         {error && <div className="text-red-400 mt-4 text-xs bg-red-500/10 px-4 py-2 rounded-lg border border-red-500/20 text-center max-w-xs">{error}</div>}
         
         {/* Current Context Info */}
         <div className="mt-4 text-[10px] text-slate-600 font-medium uppercase tracking-widest text-center">
            {selectedLang.label} • {selectedTopic.en}
         </div>
      </div>

      {/* Topic Selection Bar */}
      <div className="w-full py-6 overflow-x-auto whitespace-nowrap no-scrollbar px-4 mask-linear-fade">
         {TOPICS.map(topic => (
            <button
               key={topic.id}
               onClick={() => handleTopicClick(topic)}
               className={`inline-block px-6 py-3 rounded-full text-sm font-bold tracking-wider uppercase mr-3 border transition-colors shadow-sm ${
                  selectedTopic.id === topic.id
                  ? 'bg-indigo-600 border-indigo-500 text-white shadow-md'
                  : 'bg-slate-800 border-slate-700 text-slate-400 hover:border-slate-500 hover:text-white'
               }`}
            >
               {topic.en}
            </button>
         ))}
      </div>

      {/* Topic Switch Modal */}
      {showTopicModal && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
           <div className="bg-slate-900 border border-slate-700 rounded-2xl p-6 max-w-sm w-full shadow-2xl transform scale-100 transition-all">
              <h3 className="text-lg font-bold text-white mb-2">Switch Topic</h3>
              <p className="text-slate-400 text-sm mb-6">
                 You selected <span className="text-indigo-400 font-semibold">{showTopicModal.en}</span>. 
                 How would you like to proceed?
              </p>
              <div className="flex flex-col gap-3">
                 <button 
                    onClick={() => confirmTopicSwitch(true)}
                    className="w-full py-3 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl font-bold text-sm transition-colors flex items-center justify-center gap-2"
                 >
                    Start New Conversation
                    <span className="text-indigo-200 text-xs font-normal">(Resets context)</span>
                 </button>
                 <button 
                    onClick={() => confirmTopicSwitch(false)}
                    className="w-full py-3 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl font-medium text-sm transition-colors border border-slate-700"
                 >
                    Continue Here
                    <span className="block text-[10px] text-slate-500 mt-0.5">Tell your friend: "Let's talk about {showTopicModal.en}"</span>
                 </button>
                 <button 
                    onClick={() => setShowTopicModal(null)}
                    className="mt-2 text-slate-500 text-xs hover:text-slate-400"
                 >
                    Cancel
                 </button>
              </div>
           </div>
        </div>
      )}

    </div>
  );
};

export default VoiceBuddy;