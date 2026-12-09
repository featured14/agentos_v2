import tseslint from "typescript-eslint";
export default [{ ignores: ["out/**"] }, ...tseslint.configs.recommended];
