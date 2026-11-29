import { useEffect } from 'react';
import { useApp } from '@/store';
import { AppShell } from '@/components/AppShell';
import { OverviewPage } from '@/pages/OverviewPage';
import { RegionsPage } from '@/pages/RegionsPage';
import { PlannerPage } from '@/pages/PlannerPage';
import { SimulatorPage } from '@/pages/SimulatorPage';
import { OptimizerPage } from '@/pages/OptimizerPage';
import { ComparisonPage } from '@/pages/ComparisonPage';
import { AnalyticsPage } from '@/pages/AnalyticsPage';
import { SettingsPage } from '@/pages/SettingsPage';
import { makeSimulationConfig } from '@/simulation/config';

function CurrentPage() {
  const page = useApp((s) => s.page);
  switch (page) {
    case 'overview':
      return <OverviewPage />;
    case 'regions':
      return <RegionsPage />;
    case 'planner':
      return <PlannerPage />;
    case 'simulator':
      return <SimulatorPage />;
    case 'optimizer':
      return <OptimizerPage />;
    case 'comparison':
      return <ComparisonPage />;
    case 'analytics':
      return <AnalyticsPage />;
    case 'settings':
      return <SettingsPage />;
    default:
      return <OverviewPage />;
  }
}

export default function App() {
  useEffect(() => {
    const state = useApp.getState();
    if (state.regions.length > 0) return;
    const fresh = makeSimulationConfig();
    useApp.setState({
      regions: fresh.regions,
      groups: fresh.groups,
      baseConfig: fresh,
    });
  }, []);

  return (
    <AppShell>
      <CurrentPage />
    </AppShell>
  );
}
