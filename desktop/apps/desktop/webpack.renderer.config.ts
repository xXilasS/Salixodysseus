import type { Configuration } from "webpack";

import { typescriptRules } from "./webpack.rules.js";

export const rendererConfig: Configuration = {
  module: {
    rules: [
      ...typescriptRules,
      {
        test: /\.css$/,
        use: ["style-loader", "css-loader"],
      },
    ],
  },
  resolve: {
    extensionAlias: {
      ".js": [".ts", ".js"],
      ".jsx": [".tsx", ".jsx"],
    },
    extensions: [".js", ".ts", ".jsx", ".tsx", ".css"],
  },
};
