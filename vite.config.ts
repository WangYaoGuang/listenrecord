import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Vite 配置同时服务 Web 版与 Tauri 桌面版：
 * - base: './' 让 dist/ 可被 Tauri 自定义协议从任意路径加载
 * - clearScreen: false 保留 `tauri dev` 的 Rust 日志
 * - watch 忽略 src-tauri，避免 Rust 编译触发前端热更新
 */
export default defineConfig({
  plugins: [react()],
  base: './',
  clearScreen: false,
  envPrefix: ['VITE_', 'TAURI_'],
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    hmr: { host: '127.0.0.1' },
    watch: { ignored: ['**/src-tauri/**'] },
  },
  build: {
    target: 'es2021',
    outDir: 'dist',
  },
});
