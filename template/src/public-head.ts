// Keep the v1.1.0 entry point for existing routes. Additive installs retain
// this file, so new modules import the route-aware helper directly.
export { routeHead as publicHead } from './route-head'
