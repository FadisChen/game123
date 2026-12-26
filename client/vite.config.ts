import { defineConfig, type Plugin } from "vite";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = fileURLToPath(new URL(".", import.meta.url));

/** Dev only：讓 `/join/:code`、`/host`、`/` 在 Vite dev server 上跟正式環境的 Express 路由行為一致。 */
function devRoutingPlugin(): Plugin {
  return {
    name: "dev-routing",
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        if (!req.url) return next();
        // 網址可能帶 ?view=2d，只比對路徑部分。
        const [pathname] = req.url.split("?");
        if (pathname === "/" || pathname.startsWith("/join/")) {
          req.url = "/player.html";
        } else if (pathname === "/host") {
          req.url = "/host.html";
        }
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [devRoutingPlugin()],
  build: {
    rollupOptions: {
      input: {
        player: `${__dirname}player.html`,
        host: `${__dirname}host.html`,
      },
    },
  },
  server: {
    // 音樂檔位於 monorepo 根目錄的 asserts/，開發伺服器也需要允許 Vite 讀取它。
    fs: { allow: [path.resolve(__dirname, "..")] },
    proxy: {
      "/socket.io": {
        target: "http://localhost:3001",
        ws: true,
      },
    },
  },
});
