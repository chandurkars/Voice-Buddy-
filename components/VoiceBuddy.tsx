import React, { useState, useRef, useEffect, useCallback } from 'react';
import { GoogleGenAI, LiveServerMessage, Modality } from '@google/genai';
import { createBlob, decodeAudioData } from '../utils/audioUtils';
import Orb from './Orb';

// Audio Context Constants
const INPUT_SAMPLE_RATE = 16000;
const OUTPUT_SAMPLE_RATE = 24000;

// Configuration Options
interface Topic {
  id: string;
  en: string;
  hi: string;
  mr: string;
}

const TOPICS: Topic[] = [
  { id: 'psychology', en: "Talk Psychology", hi: "Talk Psychology", mr: "Talk Psychology" },
  { id: 'confession', en: "Any confession?", hi: "Any confession?", mr: "Any confession?" },
  { id: 'astrology', en: "Astrology", hi: "Astrology", mr: "Astrology" },
  { id: 'sports', en: "Sports", hi: "Sports", mr: "Sports" },
  { id: 'cooking', en: "Cooking", hi: "Cooking", mr: "Cooking" },
  { id: 'horror', en: "Listen to horror stories", hi: "Listen to horror stories", mr: "Listen to horror stories" }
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

const VoiceBuddy: React.FC = () => {
  // --- UI State ---
  const [isSetup, setIsSetup] = useState(true);
  const [selectedTopic, setSelectedTopic] = useState<Topic>(TOPICS[0]);
  const [selectedLang, setSelectedLang] = useState(LANGUAGES[0]);
  const [selectedVoice, setSelectedVoice] = useState(VOICES[0]);
  const [showTopicModal, setShowTopicModal] = useState<Topic | null>(null);
  const [showPrivacyModal, setShowPrivacyModal] = useState(false);

  // --- Session State ---
  const [isConnected, setIsConnected] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [volume, setVolume] = useState(0);
  const [status, setStatus] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  
  // --- Audio Refs ---
  const audioContextRef = useRef<AudioContext | null>(null);
  const inputContextRef = useRef<AudioContext | null>(null);
  const sessionPromiseRef = useRef<Promise<any> | null>(null);
  const scriptProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const inputSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  
  // Playback scheduling
  const nextStartTimeRef = useRef<number>(0);
  const sourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());

  const stopAudio = useCallback(() => {
    console.log("Stopping audio...");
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

    setIsConnected(false);
    setIsSpeaking(false);
    setVolume(0);
    nextStartTimeRef.current = 0;
  }, []);

  const connect = async (topicOverride?: Topic) => {
    const topicToUse = topicOverride || selectedTopic;
    setError(null);
    setStatus("Initializing...");
    setIsSetup(false); // Switch to Chat View

    try {
      // 1. Audio Setup
      const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
      
      const outputCtx = new AudioContextClass({ sampleRate: OUTPUT_SAMPLE_RATE });
      const inputCtx = new AudioContextClass({ sampleRate: INPUT_SAMPLE_RATE });
      
      // CRITICAL: Resume contexts immediately to ensure audio flows
      await outputCtx.resume();
      await inputCtx.resume();

      audioContextRef.current = outputCtx;
      inputContextRef.current = inputCtx;
      nextStartTimeRef.current = outputCtx.currentTime;

      setStatus("Requesting Mic...");
      const stream = await navigator.mediaDevices.getUserMedia({ 
        audio: {
          echoCancellation: true, // Vital for preventing self-talk
          noiseSuppression: true,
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
              
              // Volume Calc for Visualization
              let sum = 0;
              for(let i=0; i<inputData.length; i++) sum += inputData[i] * inputData[i];
              const rms = Math.sqrt(sum / inputData.length);
              // Smooth volume transition
              if (!isSpeaking) setVolume(v => v * 0.8 + rms * 2.0); 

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
            // A. Handle Interruption
            if (message.serverContent?.interrupted) {
               console.log("Interrupted");
               sourcesRef.current.forEach(src => { try { src.stop(); } catch(e) {} });
               sourcesRef.current.clear();
               setIsSpeaking(false);
               nextStartTimeRef.current = audioContextRef.current?.currentTime || 0;
            }

            // B. Handle Audio Output
            const base64Audio = message.serverContent?.modelTurn?.parts?.[0]?.inlineData?.data;
            if (base64Audio && audioContextRef.current) {
              setIsSpeaking(true);
              try {
                const ctx = audioContextRef.current;
                const audioBuffer = await decodeAudioData(base64Audio, ctx, OUTPUT_SAMPLE_RATE);
                
                // Calculate output volume for visualization
                const chanData = audioBuffer.getChannelData(0);
                let sum = 0;
                // Sampling for performance
                for(let i=0; i<chanData.length; i+=50) sum += chanData[i] * chanData[i];
                const rms = Math.sqrt(sum / (chanData.length/50));
                setVolume(v => rms * 4); // Boost visual volume for output

                const source = ctx.createBufferSource();
                source.buffer = audioBuffer;
                source.connect(ctx.destination);
                
                const startTime = Math.max(nextStartTimeRef.current, ctx.currentTime);
                source.start(startTime);
                nextStartTimeRef.current = startTime + audioBuffer.duration;
                
                sourcesRef.current.add(source);
                source.onended = () => {
                  sourcesRef.current.delete(source);
                  if (sourcesRef.current.size === 0) {
                      setIsSpeaking(false);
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
            setError("Connection Lost. Please retry.");
            stopAudio();
          }
        },
        config: {
          responseModalities: [Modality.AUDIO],
          systemInstruction: `You are a helpful and empathetic AI Friend.
          
          CONTEXT:
          - Topic: "${topicToUse.en}".
          - Language: "${selectedLang.label}".
          
          INSTRUCTIONS:
          1. **Language:** Speak ${selectedLang.label}. If Hindi/Marathi, mix English words naturally (Hinglish/Minglish).
          2. **Tone:** Empathic, warm, matching user's energy.
          3. **Interaction:** Keep responses concise (2-3 sentences max usually) to allow back-and-forth.
          4. **Audio:** If you hear noise or silence, wait. Do not hallucinate a conversation. If you don't understand, ask "Could you say that again?".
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
  };
  
  const handleNewChat = () => {
    stopAudio();
    setIsSetup(true);
    setStatus("");
  }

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
    // User requested "keep in English ONLY" for topics, so we return 'en' or the direct string
    // But since the interface structure handles localization, we use the fields we populated with English.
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

        {/* Topic Grid */}
        <div className="mb-8">
          <label className="block text-slate-400 text-[10px] font-bold mb-2 uppercase tracking-wide">Start Talking About...</label>
          <div className="grid grid-cols-2 gap-3 max-h-48 overflow-y-auto pr-2 custom-scrollbar">
             {TOPICS.map(topic => (
               <button
                 key={topic.id}
                 onClick={() => setSelectedTopic(topic)}
                 className={`p-3 rounded-lg text-left text-xs transition-all border ${
                    selectedTopic.id === topic.id
                    ? 'border-emerald-500 bg-emerald-500/20 text-emerald-100'
                    : 'border-slate-700 bg-slate-800/50 text-slate-400 hover:border-slate-600'
                 }`}
               >
                 {/* Always Displaying English/Specified Text as requested */}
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
             : 'bg-emerald-500/10 border-emerald-500/50 text-emerald-400 hover:bg-emerald-500 hover:text-white'
           }`}
        >
          {isConnected ? "Disconnect" : (status === "Initializing..." ? "Connecting" : "Resume")}
        </button>
      </div>

      {/* Visualizer Area */}
      <div className="flex-1 flex flex-col items-center justify-center w-full relative">
         <Orb isActive={isConnected} isSpeaking={isSpeaking} volume={volume} />
         <div className="mt-8 text-slate-400 font-medium animate-pulse text-sm">
            {status || "Ready"}
         </div>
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
               className={`inline-block px-5 py-2 rounded-full text-xs font-medium mr-3 border transition-colors shadow-sm ${
                  selectedTopic.id === topic.id
                  ? 'bg-indigo-600 border-indigo-500 text-white'
                  : 'bg-slate-800 border-slate-700 text-slate-400 hover:border-slate-500'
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