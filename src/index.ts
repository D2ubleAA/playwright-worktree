export { doctor, type DoctorOptions, type Diagnosis, type Finding } from './doctor.js';
export { buildWorktree, type BuildOptions } from './build.js';
export { withWorktree } from './config.js';
export { readManifest, validateManifest, type Manifest, type BuildFile } from './manifest.js';
export { startPreview, type PreviewOptions, type Preview } from './server.js';
export {
  verify,
  message,
  guidance,
  type Target,
  type VerifyOptions,
  type Evidence,
  type Issue,
  type Code,
  type Status,
} from './verify.js';
