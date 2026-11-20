import { defineConfig } from "vitest/config";

export default defineConfig({
	resolve: { tsconfigPaths: true },
	test: {
		env: { PI_OFFLINE: "1" },
		testTimeout: 30_000,
	},
});
