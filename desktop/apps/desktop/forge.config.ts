import type { ForgeConfig } from "@electron-forge/shared-types";
import { MakerDeb } from "@electron-forge/maker-deb";
import { MakerRpm } from "@electron-forge/maker-rpm";
import { MakerSquirrel } from "@electron-forge/maker-squirrel";
import { MakerZIP } from "@electron-forge/maker-zip";
import { WebpackPlugin } from "@electron-forge/plugin-webpack";
import { resolve } from "node:path";

import { mainConfig } from "./webpack.main.config.js";
import { rendererConfig } from "./webpack.renderer.config.js";

const config: ForgeConfig = {
  packagerConfig: {
    asar: true,
    extraResource: [
      resolve(__dirname, "../agentd/dist/agentd.cjs"),
      resolve(__dirname, "../agentd/dist/pty-host.cjs"),
      resolve(__dirname, "../agentd/dist/node_modules"),
      resolve(__dirname, "../agentd/dist/drizzle"),
    ],
  },
  makers: [
    new MakerSquirrel({}, ["win32"]),
    new MakerZIP({}, ["darwin"]),
    new MakerDeb({}, ["linux"]),
    new MakerRpm({}, ["linux"]),
  ],
  plugins: [
    new WebpackPlugin({
      mainConfig,
      renderer: {
        config: rendererConfig,
        entryPoints: [
          {
            html: "./src/index.html",
            js: "./src/renderer.tsx",
            name: "main_window",
            preload: {
              js: "./src/preload.ts",
            },
          },
        ],
      },
    }),
  ],
};

export default config;
