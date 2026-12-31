import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { registerSW } from 'virtual:pwa-register';
import { createQueryClient } from './api/queryClient';
import { routes } from './router';
import './index.css';

const queryClient = createQueryClient();
const router = createBrowserRouter(routes);

// A new version waits until someone taps Refresh (`UpdateNote`), which reloads its own tab. Without this
// hook, the plugin would also reload every other open tab, and lose what is being typed there.
registerSW({ onNeedReload: () => {} });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
