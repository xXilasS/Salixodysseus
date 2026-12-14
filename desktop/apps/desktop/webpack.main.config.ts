import type { Configuration } from "webpack";

import { rules } from "./webpack.rules.js";

export const mainConfig: Configuration = {
  entry: "./src/main.ts",
  module: {
    rules,
  },
  resolve: {
    extensionAlias: {
      ".js": [".ts", ".js"],
      ".jsx": [".tsx", ".jsx"],
    },
    extensions: [".js", ".ts", ".jsx", ".tsx", ".css", ".json"],
  },
};
