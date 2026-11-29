// Reuse the dashboard's Tailwind theme so the replay matches the live Judge Mode page.
const jiti = require(require.resolve("jiti", { paths: [require.resolve("tailwindcss")] }))(__filename);
const base = jiti(__dirname + "/../tailwind.config.ts").default;

module.exports = {
  ...base,
  content: [__dirname + "/main.tsx", __dirname + "/../src/components/judge/**/*.tsx", __dirname + "/../src/components/ui/**/*.tsx"],
};
