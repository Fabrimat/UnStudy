import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Component tests only (no Tailwind, no dev server): jsdom + Testing Library.
export default defineConfig({
  plugins: [react()],
  define: { __BUILD_TIME__: JSON.stringify(new Date(0).toISOString()), __COMMIT__: JSON.stringify('') },
  test: { environment: 'jsdom', include: ['src/**/*.test.tsx'] },
});
