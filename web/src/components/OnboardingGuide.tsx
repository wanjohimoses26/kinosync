import React, { useState } from 'react';
import {
  Armchair,
  ArrowLeft,
  ArrowRight,
  Check,
  Film,
  Globe,
  KeyRound,
  Sparkles,
  X,
} from 'lucide-react';

const GUIDE_STEPS = [
  {
    icon: Film,
    eyebrow: 'Step 1 of 4 • Best Quality',
    title: 'Watch Local Movies With Zero Buffering',
    body: 'If both you and your partner already have the movie file on your computers, each of you simply drops your own copy onto the screen. It plays straight from your computer in full quality while Play, Pause, and Seek stay locked together.',
    tip: 'Only one person has the file? Click "Transfer" in the top bar to stream live or send the movie file to each other before starting.',
  },
  {
    icon: Globe,
    eyebrow: 'Step 2 of 4 • Watch Anything Together',
    title: 'YouTube, Twitch, Websites & Screen Share',
    body: 'Click the Activity button in the top bar to switch anytime between local movies, synced YouTube videos, Live TV streams, sharing your browser/screen, or browsing streaming websites together in one shared window.',
    tip: 'While browsing streaming sites together, the host can click "Privacy Shield" to hide the screen while typing a password.',
  },
  {
    icon: Armchair,
    eyebrow: 'Step 3 of 4 • Hang Out Naturally',
    title: 'Take a Seat, Talk & React',
    body: 'Click any open Seat at the bottom to turn on your mic or webcam. Turn on "Movie Voice Auto-Duck" in the sliders menu so movie audio dips softly whenever your partner speaks—no more pausing just to ask a question.',
    tip: 'Use Space to Play/Pause, F for Fullscreen, G/H to adjust subtitle timing, and ||spoilers|| in chat to hide plot twists.',
  },
  {
    icon: KeyRound,
    eyebrow: 'Step 4 of 4 • Never Copy Links Again',
    title: 'Use an Easy Party Code',
    body: 'Open Invite and pick a shared Party Name + Passphrase once (like "cozy-cinema"). Next movie night, your partner just clicks "Join a Friend\'s Party" and enters those two words to jump right in—even if the internet link refreshes.',
    tip: 'You can always fall back to Copy Link or scanning the QR code anytime.',
  },
];

export const QuickGuideModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [step, setStep] = useState(0);
  const current = GUIDE_STEPS[step];
  const Icon = current.icon;
  const isLast = step === GUIDE_STEPS.length - 1;

  const finish = () => {
    localStorage.setItem('kinosync_guide_seen', '1');
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={finish}>
      <div className="modal-panel" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, color: 'var(--text-secondary)' }}>
            <Sparkles size={14} /> {current.eyebrow}
          </div>
          <button className="btn btn-icon btn-ghost" onClick={finish} title="Close guide">
            <X size={16} />
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '6px 0' }}>
          <div
            style={{
              width: 44,
              height: 44,
              borderRadius: 12,
              background: 'rgba(255,255,255,0.07)',
              display: 'grid',
              placeItems: 'center',
            }}
          >
            <Icon size={22} />
          </div>
          <div style={{ fontSize: 19, fontWeight: 650, letterSpacing: '-0.02em' }}>{current.title}</div>
          <div style={{ fontSize: 13.5, color: 'var(--text-secondary)', lineHeight: 1.55 }}>{current.body}</div>
          <div
            style={{
              padding: '10px 12px',
              borderRadius: 10,
              background: 'rgba(255,255,255,0.04)',
              border: '1px solid var(--border-subtle)',
              fontSize: 12.5,
              color: 'var(--text-primary)',
            }}
          >
            <strong>Tip:</strong> {current.tip}
          </div>
        </div>

        {/* Step dots + navigation */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: 6 }}>
          <div style={{ display: 'flex', gap: 6 }}>
            {GUIDE_STEPS.map((_, idx) => (
              <button
                key={idx}
                onClick={() => setStep(idx)}
                style={{
                  width: idx === step ? 22 : 7,
                  height: 7,
                  borderRadius: 99,
                  border: 'none',
                  background: idx === step ? '#f4f4f6' : 'rgba(255,255,255,0.18)',
                  transition: 'width 0.18s ease',
                }}
                aria-label={`Step ${idx + 1}`}
              />
            ))}
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            {step > 0 ? (
              <button className="btn btn-sm" onClick={() => setStep((s) => s - 1)}>
                <ArrowLeft size={13} /> Back
              </button>
            ) : (
              <button className="btn btn-sm btn-ghost" onClick={finish}>
                Skip
              </button>
            )}
            {isLast ? (
              <button className="btn btn-sm btn-primary" onClick={finish}>
                <Check size={13} /> Got It, Let&apos;s Watch
              </button>
            ) : (
              <button className="btn btn-sm btn-primary" onClick={() => setStep((s) => s + 1)}>
                Next <ArrowRight size={13} />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
