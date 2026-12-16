import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';

const version = Number(process.versions.node.split('.')[0]);
if (version < 24) {
  console.error('Node.js 24 or later is required.');
  process.exit(1);
}

const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('PORT must be an integer from 1 to 65535.');
  process.exit(1);
}

process.env.WEB_DIST = fileURLToPath(new URL('./runtime/web/', import.meta.url));
try {
  await import('./runtime/dist/index.js');
} catch (error) {
  if (error.code !== 'EADDRINUSE') throw error;
  console.error(`Port ${port} is in use. Close the other server or set PORT to a free port.`);
  process.exit(1);
}

console.log(`\nThis computer: http://localhost:${port}`);
try {
  const addresses = new Set(
    Object.values(networkInterfaces()).flat()
      .filter((entry) => entry && entry.family === 'IPv4' && !entry.internal)
      .map((entry) => entry.address),
  );
  for (const address of addresses) console.log(`Same Wi-Fi:   http://${address}:${port}`);
} catch {
  console.log(`For Wi-Fi, use this computer's LAN IPv4 address with port ${port}.`);
}
console.log('\nKeep this window open while playing. Press Ctrl+C to stop.');
