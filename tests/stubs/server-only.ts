/**
 * Stub for the `server-only` package under Vitest.
 *
 * That package deliberately throws unless the bundler applies the `react-server`
 * condition, which Vitest's node environment does not. Without this alias, any
 * module carrying the `import 'server-only'` guard — which is most of the
 * server-side code worth testing — cannot be imported by a test at all.
 *
 * Aliasing it away does not weaken the guard where it matters: the real package
 * is still what Next.js resolves during a build, so an accidental client import
 * still fails the build.
 */
export {}
