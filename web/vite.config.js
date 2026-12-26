import react from '@vitejs/plugin-react';
export default { plugins: [react()], test: { testTimeout: 15000, maxWorkers: 1 } };
