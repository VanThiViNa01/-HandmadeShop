require('./helpers/handmadeReadNoDatabaseGuard.cjs');
const test = require('node:test'), assert = require('node:assert/strict');
// Load only offline parser code, never mysql2/promise, a connection or a pool.
const textParser = require('../node_modules/mysql2/lib/parsers/text_parser');
const binaryParser = require('../node_modules/mysql2/lib/parsers/binary_parser');
const Types = require('../node_modules/mysql2/lib/constants/types');
for (const [name, parser] of [['text', textParser], ['binary', binaryParser]]) {
    test(`mysql2 ${name} DATETIME/TIMESTAMP decoding honors per-query dateStrings without mutating config`, () => {
        const config = { timezone: '+07:00', dateStrings: false, supportBigNumbers: false, bigNumberStrings: false };
        const original = structuredClone(config);
        for (const columnType of [Types.DATETIME, Types.TIMESTAMP]) {
            const fields = [{ name: 'at', table: 'fixture', columnType, characterSet: 63, encoding: 'utf8', flags: 0, decimals: 3 }];
            const raw = '2026-10-27 03:00:00.123', shifted = new Date('2026-10-26T20:00:00.123Z');
            const packet = { offset: 0, readInt8: () => 0, readLengthCodedString: () => raw,
                readDateTimeString: () => raw, parseDateTime: () => shifted, readDateTime: () => shifted };
            for (const dateStrings of [false, true, false]) {
                const options = { dateStrings };
                const Parser = parser(fields, options, config);
                const result = new Parser(fields).next(packet, fields, options);
                assert.equal(result.at, dateStrings ? raw : shifted);
            }
        }
        assert.deepEqual(config, original);
    });
}
