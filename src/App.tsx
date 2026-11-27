import { useEffect } from 'react';
import { useStore } from './store';
import { CanvasStage } from './render/CanvasStage';
import { TopBar } from './ui/TopBar';
import { DetailsPanel } from './ui/DetailsPanel';
import { LandingScreen } from './ui/LandingScreen';
import { SummaryModal } from './ui/SummaryModal';
import { ExportModal } from './ui/ExportModal';
import { GedcomExportModal } from './ui/GedcomExportModal';

export default function App() {
  const phase = useStore((s) => s.phase);
  const theme = useStore((s) => s.theme);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  return (
    <div className="app">
      {phase === 'ready' ? (
        <>
          <CanvasStage />
          <TopBar />
          <DetailsPanel />
          <SummaryModal />
          <ExportModal />
          <GedcomExportModal />
        </>
      ) : (
        <LandingScreen />
      )}
    </div>
  );
}
