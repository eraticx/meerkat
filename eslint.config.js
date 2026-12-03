import boundaries from "eslint-plugin-boundaries";
import baseConfig from "@meerkat/eslint-config";
import { fileURLToPath, URL } from "node:url";

const repositoryRoot = fileURLToPath(new URL(".", import.meta.url));

const elements = [
  { type: "desktop", pattern: ["apps/desktop/src/**", "apps/desktop/dist/**"] },
  { type: "cli", pattern: ["apps/cli/src/**", "apps/cli/dist/**"] },
  { type: "backend", pattern: ["apps/backend/src/**", "apps/backend/dist/**"] },
  {
    type: "local-client",
    pattern: ["packages/local-client/src/**", "packages/local-client/dist/**"],
  },
  {
    type: "agent-tools",
    pattern: ["packages/agent-tools/src/**", "packages/agent-tools/dist/**"],
  },
  {
    type: "model-providers",
    pattern: ["packages/model-providers/src/**", "packages/model-providers/dist/**"],
  },
  { type: "network", pattern: ["packages/network/src/**", "packages/network/dist/**"] },
  {
    type: "mcp-client",
    pattern: ["packages/mcp-client/src/**", "packages/mcp-client/dist/**"],
  },
  {
    type: "tool-execution",
    pattern: ["packages/tool-execution/src/**", "packages/tool-execution/dist/**"],
  },
  { type: "protocol", pattern: ["packages/protocol/src/**", "packages/protocol/dist/**"] },
  { type: "testkit", pattern: ["packages/testkit/src/**", "packages/testkit/dist/**"] },
];

export default [
  ...baseConfig,
  {
    files: ["apps/*/scripts/**/*.mjs"],
    languageOptions: {
      globals: {
        Buffer: "readonly",
        console: "readonly",
        fetch: "readonly",
        process: "readonly",
        setTimeout: "readonly",
      },
    },
  },
  {
    files: ["apps/*/src/**/*.{ts,tsx}", "packages/*/src/**/*.{ts,tsx}"],
    plugins: { boundaries },
    settings: {
      "import/resolver": {
        typescript: {
          noWarnOnMultipleProjects: true,
          project: ["apps/*/tsconfig.json", "packages/*/tsconfig.json"],
        },
      },
      "boundaries/root-path": repositoryRoot,
      "boundaries/elements": elements,
    },
    rules: {
      "boundaries/dependencies": [
        "error",
        {
          default: "disallow",
          policies: [
            {
              from: { element: { types: "desktop" } },
              allow: { to: { element: { types: { anyOf: ["local-client", "protocol"] } } } },
            },
            {
              from: { element: { types: "cli" } },
              allow: { to: { element: { types: { anyOf: ["local-client", "protocol"] } } } },
            },
            {
              from: { element: { types: "local-client" } },
              allow: { to: { element: { types: "protocol" } } },
            },
            {
              from: { element: { types: "backend" } },
              allow: {
                to: {
                  element: {
                    types: {
                      anyOf: [
                        "agent-tools",
                        "model-providers",
                        "network",
                        "mcp-client",
                        "tool-execution",
                        "protocol",
                      ],
                    },
                  },
                },
              },
            },
            {
              from: { element: { types: "agent-tools" } },
              allow: { to: { element: { types: { anyOf: ["network", "tool-execution"] } } } },
            },
            {
              from: { element: { types: "model-providers" } },
              allow: { to: { element: { types: "network" } } },
            },
            {
              from: { element: { types: "mcp-client" } },
              allow: { to: { element: { types: "tool-execution" } } },
            },
            {
              from: { element: { types: "testkit" } },
              allow: {
                to: { element: { types: "protocol" } },
              },
            },
          ],
        },
      ],
      "boundaries/no-unknown-dependencies": "error",
      "boundaries/no-unknown-files": "error",
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@meerkat/*/src", "@meerkat/*/src/**", "**/packages/*/src/**"],
              message: "请通过包的公开 exports 导入，不得绕过包边界访问 src。",
            },
          ],
        },
      ],
    },
  },
];
