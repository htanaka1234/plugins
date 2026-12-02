import { cpSync } from 'node:fs';

export function copyFixtureTree(source, destination, filter = () => true) {
  // A filter avoids the Node 22 Windows native directory copy that misreads Unicode paths.
  cpSync(source, destination, { recursive: true, filter });
}
