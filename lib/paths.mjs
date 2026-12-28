import { sep } from 'node:path';

/** Forward slashes on every system, the way Vite and the page name files. */
export const slash = (p) => (sep === '\\' ? p.replaceAll('\\', '/') : p);
