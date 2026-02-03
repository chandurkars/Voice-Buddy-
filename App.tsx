import React from 'react';
import VoiceBuddy from './components/VoiceBuddy';

const App: React.FC = () => {
  return (
    <div className="min-h-screen flex flex-col items-center bg-slate-950 text-slate-100 overflow-hidden relative">
      {/* Background Gradient Mesh */}
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-slate-900 via-slate-950 to-black z-0"></div>

      <header className="w-full p-6 flex flex-col items-center z-10">
        <h1 className="text-xl md:text-2xl font-bold tracking-wider text-transparent bg-clip-text bg-gradient-to-r from-indigo-400 to-cyan-400 text-center uppercase drop-shadow-sm">
          Talk Anything, Ask Anything
        </h1>
        <p className="text-slate-400 text-[10px] uppercase tracking-widest mt-2 font-medium text-center opacity-80 max-w-xs leading-relaxed">
          Your AI Friend for Life, Cinema, Philosophy and more
        </p>
      </header>

      {/* Removed justify-center to fix the huge gap on mobile */}
      <main className="w-full max-w-md flex flex-col items-center flex-grow z-10 px-4 pb-4 mt-2">
        <VoiceBuddy />
      </main>
    </div>
  );
};

export default App;