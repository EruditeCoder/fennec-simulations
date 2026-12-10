// Loaded with --import before a script, it makes the Node running it say it is an older one, so the version check can be tried.
Object.defineProperty(process, 'version', { value: 'v22.1.0' });
