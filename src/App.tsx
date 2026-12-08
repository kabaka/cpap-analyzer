import { RouterProvider } from 'react-router-dom';
import { router } from '@/router';
import { RootErrorBoundary } from '@/components/errors';

function App() {
  return (
    <RootErrorBoundary>
      {/* React Router 7 wraps router state updates in React.startTransition by
          default. This app was built and tested against v6's synchronous updates
          (v7_startTransition was never enabled), and the debounced URL-state
          sync in useURLStateSync and lazy-route deep links depend on it. Opt out
          to keep v6 semantics. See ADR 0033. */}
      <RouterProvider router={router} useTransitions={false} />
    </RootErrorBoundary>
  );
}

export default App;
