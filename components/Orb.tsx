import React from 'react';

interface OrbProps {
  isActive: boolean;
  isSpeaking: boolean;
  volume: number; // 0 to 1
  avatar?: string | null;
}

const Orb: React.FC<OrbProps> = ({ isActive, isSpeaking, volume, avatar }) => {
  // Base size of the orb
  const baseSize = 160;
  // Dynamic scale based on volume (only if active AND no avatar, or subtle if avatar)
  const scale = isActive ? 1 + volume * 0.2 : 1;
  
  // Determine colors based on state
  let coreColor = "bg-slate-700";
  let glowColor = "bg-slate-600";
  let ringColor = "border-slate-700";

  if (isActive) {
    if (isSpeaking) {
      // AI is speaking (Teal/Cyan theme)
      coreColor = "bg-teal-400";
      glowColor = "bg-teal-500";
      ringColor = "border-teal-500/30";
    } else {
      // User is speaking / AI Listening (Blue/Indigo theme)
      coreColor = "bg-indigo-400";
      glowColor = "bg-indigo-500";
      ringColor = "border-indigo-500/30";
    }
  }

  return (
    <div className="relative flex items-center justify-center" style={{ width: 300, height: 300 }}>
      {/* Outer Rings (Decoration) - Always visible but subdued if avatar is there */}
      <div 
        className={`absolute rounded-full border ${ringColor} transition-all duration-700`}
        style={{ 
          width: isActive ? 280 : 180, 
          height: isActive ? 280 : 180,
          opacity: isActive ? 0.5 : 0.1
        }}
      />
      <div 
        className={`absolute rounded-full border ${ringColor} transition-all duration-1000 delay-75`}
        style={{ 
          width: isActive ? 240 : 170, 
          height: isActive ? 240 : 170,
          opacity: isActive ? 0.6 : 0.15
        }}
      />

      {/* Glow Effect */}
      <div
        className={`absolute rounded-full blur-2xl transition-all duration-200 ${glowColor}`}
        style={{
          width: baseSize * scale * 1.2,
          height: baseSize * scale * 1.2,
          opacity: isActive ? (avatar ? 0.3 : 0.4) : 0,
        }}
      />

      {/* Core Orb / Avatar Container */}
      <div
        className={`relative rounded-full transition-all duration-100 shadow-xl flex items-center justify-center overflow-hidden ${!avatar ? coreColor : 'bg-black'} ${isActive && !avatar ? 'animate-slow-pulse' : ''}`}
        style={{
          width: baseSize * scale,
          height: baseSize * scale,
          opacity: isActive ? 1 : 0.3,
          boxShadow: isActive ? `0 0 ${20 + volume * 20}px rgba(255,255,255,0.3)` : 'none'
        }}
      >
        {avatar ? (
          <div className="relative w-full h-full">
             <img 
               src={avatar} 
               alt="Avatar" 
               className="w-full h-full object-cover"
               style={{
                  // Subtle zoom/pulse when speaking instead of jaw drop
                  transform: isActive && isSpeaking ? `scale(${1 + volume * 0.05})` : 'scale(1)',
                  transition: 'transform 0.1s ease-out'
               }}
             />
             {/* Optional tint when inactive */}
             {!isActive && <div className="absolute inset-0 bg-black/40" />}
          </div>
        ) : (
          !isActive && (
             <span className="text-slate-900 font-semibold text-lg">OFFLINE</span>
          )
        )}
      </div>
    </div>
  );
};

export default Orb;