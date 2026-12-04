import tsParser from "@typescript-eslint/parser";
import reactHooks from "eslint-plugin-react-hooks";

const sourceFiles = [
  "app/**/*.{ts,tsx}",
  "components/**/*.{ts,tsx}",
  "contexts/**/*.{ts,tsx}",
  "data/**/*.{ts,tsx}",
  "domain/**/*.{ts,tsx}",
  "hooks/**/*.{ts,tsx}",
];

const forbiddenPresentationImports = [
  "@/app/**",
  "@/components/**",
  "@/contexts/**",
  "@/hooks/**",
  "../app/**",
  "../components/**",
  "../contexts/**",
  "../hooks/**",
];

export default [
  {
    files: sourceFiles,
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaFeatures: { jsx: true },
        ecmaVersion: "latest",
        sourceType: "module",
      },
    },
    plugins: {
      "react-hooks": reactHooks,
    },
    rules: {
      "react-hooks/rules-of-hooks": "error",
    },
  },
  {
    files: ["domain/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: forbiddenPresentationImports,
              message:
                "Domain logic must not depend on screens, UI, contexts, or hooks.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["data/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: forbiddenPresentationImports,
              message:
                "Data/storage code must not depend on screens, UI, contexts, or hooks.",
            },
          ],
        },
      ],
    },
  },
];
