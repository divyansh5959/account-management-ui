// The app version, in one place. Bump it for every release: the service worker's cache name is built from it,
// so a new value makes browsers download the new files and show "Update available".
// Loaded as a classic script by both the page and the service worker (self === window on the page).
self.APP_VERSION = '2.0.0';
