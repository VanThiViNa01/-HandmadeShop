// Preload for READ-ONLY unit/HTTP harness tests. Fail before driver/config/network use.
const Module = require('node:module');
const net = require('node:net');
const originalLoad = Module._load;
Module._load = function(name, ...args) {
    if (/^(?:mysql2?|dotenv)(?:\/|$)/.test(name) || /(?:^|[\\/])config[\\/]database(?:\.js)?$/.test(name)) {
        throw new Error('READ_TEST_DATABASE_IMPORT_BLOCKED: ' + name);
    }
    return originalLoad.call(this, name, ...args);
};
net.Socket.prototype.connect = function() { throw new Error('READ_TEST_NETWORK_BLOCKED'); };
net.Server.prototype.listen = function() { throw new Error('READ_TEST_LISTENER_BLOCKED'); };
