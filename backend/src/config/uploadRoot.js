const path = require('node:path');
const test = process.env.HANDMADE_TEST_UPLOAD_ROOT;
const expected = 'D:/HandmadeShop_TestMariaDB/instance_20261027_93f745bb/website-uploads';
if (test && path.resolve(test).toLowerCase() !== path.resolve(expected).toLowerCase()) throw Error('Invalid isolated test upload root');
module.exports = test ? path.resolve(test) : path.join(__dirname, '../../uploads');
