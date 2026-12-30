/** Import forms that the bundler understands. */
declare module '*?worker&url' {
  const url: string;
  export default url;
}
declare module '*?worker' {
  const WorkerClass: new () => Worker;
  export default WorkerClass;
}
declare module '*.woff' {
  const url: string;
  export default url;
}
declare module '*.css';
