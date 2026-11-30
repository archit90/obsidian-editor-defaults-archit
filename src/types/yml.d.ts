// YAML files imported by the plugin (the bundled settings file) are their text: esbuild's text loader.
declare module "*.yml" {
  const text: string;
  export default text;
}
