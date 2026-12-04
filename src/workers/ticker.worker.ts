/**
 * A clock for the online side's connection: a message each second. A worker's timer is not slowed in a hidden tab as
 * the page's own are, so the connection is still watched (a server gone silent, the next try) while the player looks
 * elsewhere. It knows nothing else.
 */
setInterval(() => postMessage(0), 1000);
