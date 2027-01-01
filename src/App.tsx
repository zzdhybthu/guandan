import React, { useState } from 'react';
import { GameConfig } from './engine/core/types';
import { getDefaultHintTier, getDefaultSeatTiers } from './engine/ai/tierMeta';
import { CareerStats, loadCareerStats } from './engine/core/stats';
import { soundEngine } from './audio/soundEngine';
import { ViewportProvider, useViewport } from './ui/useViewport';
import { SakuraPetals } from './ui/components/SakuraPetals';
import { LobbyScreen } from './ui/components/LobbyScreen';
import { GameTable } from './ui/components/GameTable';
import { RulesModal } from './ui/components/RulesModal';
import { ElementGalleryModal } from './ui/components/ElementGalleryModal';

const defaultGuandanSeats = getDefaultSeatTiers('guandan');

const INITIAL_CONFIG: GameConfig = {
  gameId: 'guandan',
  startingLevel: 2,
  enableTribute: true,
  hintConfig: { aiTierId: getDefaultHintTier('guandan') },
  aiConfigs: [
    { seatIndex: 1, name: '苍月 凛', characterId: 'rin', aiTierId: defaultGuandanSeats[0] },
    { seatIndex: 2, name: '白羽 澪', characterId: 'mio', aiTierId: defaultGuandanSeats[1] },
    { seatIndex: 3, name: '黑崎 岚', characterId: 'ren', aiTierId: defaultGuandanSeats[2] },
  ],
};

function AppStage() {
  const vp = useViewport();
  const [screen, setScreen] = useState<'lobby' | 'table'>('lobby');
  const [config, setConfig] = useState<GameConfig>(INITIAL_CONFIG);
  const [career, setCareer] = useState<CareerStats>(() => loadCareerStats());
  const [rulesOpen, setRulesOpen] = useState(false);
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [muted, setMuted] = useState<boolean>(() => soundEngine.isMuted());
  const [bgmOn, setBgmOn] = useState<boolean>(() => soundEngine.isBgmEnabled());

  const handleToggleMute = () => {
    const next = !muted;
    setMuted(next);
    soundEngine.setMuted(next);
  };

  const handleToggleBgm = () => {
    const next = !bgmOn;
    setBgmOn(next);
    soundEngine.setBgmEnabled(next);
  };

  const stageStyle: React.CSSProperties = vp.rotated
    ? {
        position: 'fixed',
        top: 0,
        left: `${vp.rawWidth}px`,
        width: `${vp.rawHeight}px`,
        height: `${vp.rawWidth}px`,
        transform: 'rotate(90deg)',
        transformOrigin: '0 0',
      }
    : {
        width: '100vw',
        height: '100dvh',
        position: 'relative',
      };

  return (
    <div className="w-screen h-[100dvh] overflow-hidden bg-[#0b0f1d]">
      <div
        id="salon-stage-root"
        data-rotated-stage={vp.rotated ? 'true' : 'false'}
        style={stageStyle}
        className="overflow-hidden bg-[#0b0f1d] touch-manipulation select-none"
      >
        <SakuraPetals count={screen === 'lobby' ? 14 : 7} />

        {screen === 'lobby' ? (
          <LobbyScreen
            config={config}
            career={career}
            onConfigChange={setConfig}
            onStartGame={() => {
              soundEngine.playChime();
              if (bgmOn && !muted) soundEngine.startBgmLoop();
              setScreen('table');
            }}
            onOpenRules={() => setRulesOpen(true)}
            onOpenGallery={() => setGalleryOpen(true)}
            muted={muted}
            onToggleMute={handleToggleMute}
            bgmOn={bgmOn}
            onToggleBgm={handleToggleBgm}
          />
        ) : (
          <GameTable
            config={config}
            onUpdateConfig={setConfig}
            onBackToLobby={() => {
              setCareer(loadCareerStats());
              setScreen('lobby');
            }}
            onOpenRules={() => setRulesOpen(true)}
            onOpenGallery={() => setGalleryOpen(true)}
            muted={muted}
            onToggleMute={handleToggleMute}
            bgmOn={bgmOn}
            onToggleBgm={handleToggleBgm}
            onCareerUpdated={() => setCareer(loadCareerStats())}
          />
        )}

        <RulesModal
          open={rulesOpen}
          defaultTab={config.gameId}
          onClose={() => setRulesOpen(false)}
        />

        <ElementGalleryModal
          open={galleryOpen}
          onClose={() => setGalleryOpen(false)}
        />
      </div>
    </div>
  );
}

export function App() {
  return (
    <ViewportProvider>
      <AppStage />
    </ViewportProvider>
  );
}

export default App;
