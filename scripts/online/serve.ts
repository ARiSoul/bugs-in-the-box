/**
 * The room server as a script's own child (`scratchServer`): the server itself, which ends when the script that
 * started it is gone, however that went (stopped by a signal, killed, crashed). The script holds this process's
 * standard input open and never writes to it; when the script's process ends, the system closes it, and this ends.
 * So a load test or a hostile run that is cut short leaves no server behind.
 */
process.stdin.on('end', () => process.exit(0));
process.stdin.on('close', () => process.exit(0));
process.stdin.on('error', () => process.exit(0));
process.stdin.resume();
await import('../../server/index');

export {};
