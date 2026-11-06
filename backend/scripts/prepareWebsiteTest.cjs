const fs=require('node:fs'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const root='D:/HandmadeShop_TestMariaDB/instance_20261027_93f745bb';
const {openTestDb}=require('D:/HandmadeShop/backend/scripts/lib/handmadeTestDb');
const bcrypt=require('D:/HandmadeShop/backend/node_modules/bcrypt');
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
const canonical=rows=>JSON.stringify(rows.map(r=>Object.fromEntries(Object.entries(r).sort(([a],[b])=>a.localeCompare(b)))));
const report=JSON.parse(fs.readFileSync(root+'/evidence/webprep-backup-current.json'));
const raw=fs.readFileSync(report.backup,'utf8');assert.equal(sha(raw),report.sha256);assert(report.backupVerified&&report.verifiedAgainstFreshSnapshot);
const snapshot=JSON.parse(raw);assert.equal(snapshot.database,'handmade_shop_test');assert.equal(snapshot.port,13306);
const additions={
 users:{email:'VARCHAR(190) NULL',password:'VARCHAR(255) NULL',phone:'VARCHAR(30) NULL',status:"VARCHAR(20) NOT NULL DEFAULT 'blocked'"},
 custom_requests:{product_type:'VARCHAR(100) NULL',color:'VARCHAR(100) NULL',size:'VARCHAR(100) NULL',quantity:'INT NOT NULL DEFAULT 1',expected_budget:'DECIMAL(12,2) NULL',desired_date:'DATE NULL',admin_note:'TEXT NULL',cancel_reason:'TEXT NULL',cancelled_at:'DATETIME(3) NULL',cancelled_by:'INT NULL',reject_reason:'TEXT NULL',rejected_at:'DATETIME(3) NULL',rejected_by:'INT NULL'},
 quotations:{adjustment_note:'TEXT NULL',adjustment_requested_at:'DATETIME(3) NULL',rejection_reason:'TEXT NULL',rejected_at:'DATETIME(3) NULL',updated_at:'DATETIME(3) NULL'},
 design_samples:{updated_at:'DATETIME(3) NULL'},
 orders:{order_code:'VARCHAR(64) NULL',receiver_name:'VARCHAR(150) NULL',receiver_phone:'VARCHAR(30) NULL',shipping_address:'TEXT NULL',note:'TEXT NULL',updated_at:'DATETIME(3) NULL',cancel_request_status:"VARCHAR(20) NOT NULL DEFAULT 'none'",cancel_request_reason:'TEXT NULL',cancel_requested_at:'DATETIME(3) NULL',cancel_request_decision_note:'TEXT NULL',cancel_request_decided_at:'DATETIME(3) NULL',cancel_request_decided_by:'INT NULL'}
};
const time='created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), updated_at DATETIME(3) NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)';
const ddl={
 categories:`id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,name VARCHAR(150) NOT NULL,slug VARCHAR(190) NOT NULL UNIQUE,description TEXT NULL,image_url VARCHAR(500) NULL,status VARCHAR(30) NOT NULL DEFAULT 'active',${time}`,
 products:`id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,category_id BIGINT NOT NULL,name VARCHAR(200) NOT NULL,slug VARCHAR(190) NOT NULL UNIQUE,description TEXT NULL,price DECIMAL(12,2) NOT NULL,stock_quantity INT NOT NULL DEFAULT 0,status VARCHAR(30) NOT NULL DEFAULT 'active',${time},CONSTRAINT webprep_product_category FOREIGN KEY(category_id) REFERENCES categories(id)`,
 product_images:`id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,product_id BIGINT NOT NULL,image_url VARCHAR(500) NOT NULL,is_primary BOOLEAN NOT NULL DEFAULT FALSE,created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),CONSTRAINT webprep_image_product FOREIGN KEY(product_id) REFERENCES products(id)`,
 favorites:`id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,user_id INT NOT NULL,product_id BIGINT NOT NULL,created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),UNIQUE KEY webprep_favorite(user_id,product_id),CONSTRAINT webprep_favorite_user FOREIGN KEY(user_id) REFERENCES users(id),CONSTRAINT webprep_favorite_product FOREIGN KEY(product_id) REFERENCES products(id)`,
 reviews:`id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,user_id INT NOT NULL,product_id BIGINT NOT NULL,order_id BIGINT NOT NULL,rating TINYINT NOT NULL,comment TEXT NULL,${time},UNIQUE KEY webprep_review(user_id,product_id,order_id),CONSTRAINT webprep_review_user FOREIGN KEY(user_id) REFERENCES users(id),CONSTRAINT webprep_review_product FOREIGN KEY(product_id) REFERENCES products(id),CONSTRAINT webprep_review_order FOREIGN KEY(order_id) REFERENCES orders(id),CHECK(rating BETWEEN 1 AND 5)`,
 carts:`id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,user_id INT NOT NULL UNIQUE,${time},CONSTRAINT webprep_cart_user FOREIGN KEY(user_id) REFERENCES users(id)`,
 cart_items:`id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,cart_id BIGINT NOT NULL,product_id BIGINT NOT NULL,quantity INT NOT NULL DEFAULT 1,${time},UNIQUE KEY webprep_cart_item(cart_id,product_id),CONSTRAINT webprep_item_cart FOREIGN KEY(cart_id) REFERENCES carts(id),CONSTRAINT webprep_item_product FOREIGN KEY(product_id) REFERENCES products(id)`,
 request_messages:`id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,custom_request_id BIGINT NOT NULL,sender_id INT NOT NULL,message TEXT NOT NULL,created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),CONSTRAINT webprep_message_request FOREIGN KEY(custom_request_id) REFERENCES custom_requests(id),CONSTRAINT webprep_message_sender FOREIGN KEY(sender_id) REFERENCES users(id)`
};
(async()=>{let db;try{
db=await openTestDb();
const allowedAlter=new Set(Object.entries(additions).flatMap(([table,cols])=>Object.entries(cols).map(([column,type])=>'ALTER TABLE `'+table+'` ADD COLUMN `'+column+'` '+type)));
allowedAlter.add('ALTER TABLE users ADD UNIQUE INDEX webprep_email (email)');
async function query(sql,params=[]){await db.verify();if(!sql.startsWith('ALTER TABLE '))return db.query(sql,params);
assert(allowedAlter.has(sql)&&params.length===0,'ALTER outside explicit migration allowlist');
const mysql=require('D:/HandmadeShop/backend/node_modules/mysql2/promise');const c=JSON.parse(fs.readFileSync(root+'/config/test-credentials.private.json'));
assert.equal(c.host,'127.0.0.1');assert.equal(c.port,13306);assert.equal(c.database,'handmade_shop_test');
const connection=await mysql.createConnection({host:'127.0.0.1',port:13306,database:'handmade_shop_test',user:c.appUser,password:c.appPassword,dateStrings:true,multipleStatements:false,connectTimeout:5000});
try{assert.equal(connection.connection.stream.remotePort,13306);const [r]=await connection.query('SELECT @@port AS port,@@server_id AS server_id,@@bind_address AS bind_address,VERSION() AS version,@@datadir AS datadir,@@basedir AS basedir,@@pid_file AS pid_file,@@tmpdir AS tmpdir,@@log_error AS log_error,DATABASE() AS database_name');require('D:/HandmadeShop/backend/scripts/verifyHandmadeTestInstance').validateIdentity(r[0],{datadir:root+'/data',basedir:root+'/runtime',pid_file:root+'/run/mariadb.pid',tmpdir:root+'/tmp',log_error:root+'/logs/mariadb-error.log'},'handmade_shop_test');assert.equal(Number(fs.readFileSync(root+'/run/mariadb.pid','utf8').trim()),JSON.parse(fs.readFileSync(root+'/run/launcher.json')).pid);return await connection.query(sql);}finally{await connection.end()}}
async function verifyOld(){for(const t of snapshot.tables){assert(/^[a-zA-Z0-9_]+$/.test(t.name));const fields=Object.keys(t.rows[0]||{});if(!fields.length){const [r]=await query('SELECT COUNT(*) AS n FROM `'+t.name+'`');assert.equal(Number(r[0].n),0);continue;}const [keys]=await query('SHOW KEYS FROM `'+t.name+"` WHERE Key_name='PRIMARY'");const order=keys.sort((a,b)=>a.Seq_in_index-b.Seq_in_index).map(k=>'`'+k.Column_name+'`').join(',');const [rows]=await query('SELECT '+fields.map(f=>'`'+f+'`').join(',')+' FROM `'+t.name+'` ORDER BY '+order);const originalIds=new Set(t.rows.map(r=>JSON.stringify(keys.map(k=>r[k.Column_name]))));const originals=rows.filter(r=>originalIds.has(JSON.stringify(keys.map(k=>r[k.Column_name]))));assert.equal(sha(canonical(originals)),t.rowsSha256,'Original data changed: '+t.name);}}
await verifyOld();
let changes=[];
for(const [table,columns]of Object.entries(additions))for(const [column,type]of Object.entries(columns)){const [r]=await query('SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND COLUMN_NAME=?',[table,column]);if(!r.length){await query('ALTER TABLE `'+table+'` ADD COLUMN `'+column+'` '+type);changes.push(table+'.'+column)}}
for(const [table,body]of Object.entries(ddl)){const [r]=await query('SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?',[table]);if(!r.length){await query('CREATE TABLE '+table+' ('+body+') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci');changes.push(table)}}
const [indexes]=await query("SELECT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='users' AND INDEX_NAME='webprep_email'");if(!indexes.length){await query('ALTER TABLE users ADD UNIQUE INDEX webprep_email (email)');changes.push('users.webprep_email')}
await verifyOld();
let seed=null;
if(process.argv[2]==='seed'){
const privateFile=root+'/config/website-e2e.private.json';
if(fs.existsSync(privateFile))seed=JSON.parse(fs.readFileSync(privateFile));else{seed={jwtSecret:crypto.randomBytes(48).toString('hex'),accounts:[{email:'customer@len-e2e.invalid',role:'customer',password:crypto.randomBytes(18).toString('base64url')},{email:'admin@len-e2e.invalid',role:'admin',password:crypto.randomBytes(18).toString('base64url')}]};fs.writeFileSync(privateFile,JSON.stringify(seed,null,2),{flag:'wx'})}
await query('START TRANSACTION');try{
for(const account of seed.accounts){const [r]=await query('SELECT id,role FROM users WHERE email=?',[account.email]);if(r.length){assert.equal(r[0].role,account.role);account.id=r[0].id}else{const hash=await bcrypt.hash(account.password,10);const [created]=await query('INSERT INTO users (full_name,email,password,phone,role,status) VALUES (?,?,?,?,?,?)',['TEST_WEB_'+account.role,account.email,hash,null,account.role,'active']);account.id=created.insertId}const [c]=await query('SELECT id FROM carts WHERE user_id=?',[account.id]);if(!c.length)await query('INSERT INTO carts (user_id) VALUES (?)',[account.id]);}
let [cats]=await query('SELECT id FROM categories WHERE slug=?',['test-web-len']);if(!cats.length){const [r]=await query('INSERT INTO categories (name,slug,description,status) VALUES (?,?,?,?)',['TEST — Đồ len','test-web-len','Danh mục thử nghiệm tổng hợp','active']);cats=[{id:r.insertId}]}
let [products]=await query('SELECT id FROM products WHERE slug=?',['test-web-tui-len']);if(!products.length){const [r]=await query('INSERT INTO products (category_id,name,slug,description,price,stock_quantity,status) VALUES (?,?,?,?,?,?,?)',[cats[0].id,'TEST — Túi len minh họa','test-web-tui-len','Dữ liệu thử nghiệm, hình minh họa DEMO',125000,10,'active']);products=[{id:r.insertId}]}
const [images]=await query('SELECT id FROM product_images WHERE product_id=?',[products[0].id]);if(!images.length)await query('INSERT INTO product_images (product_id,image_url,is_primary) VALUES (?,?,?)',[products[0].id,'/uploads/products/test-web-bag.svg',true]);
const [cart]=await query('SELECT id FROM carts WHERE user_id=?',[seed.accounts[0].id]);const [items]=await query('SELECT id FROM cart_items WHERE cart_id=? AND product_id=?',[cart[0].id,products[0].id]);if(!items.length)await query('INSERT INTO cart_items (cart_id,product_id,quantity) VALUES (?,?,?)',[cart[0].id,products[0].id,1]);
await query('COMMIT');fs.writeFileSync(privateFile,JSON.stringify(seed,null,2));}catch(e){await query('ROLLBACK');throw e}
}
await verifyOld();
const evidence={migrationChanges:changes,originalTablesVerified:snapshot.tables.length,originalRequests:48,originalWorkflows:42,originalEvents:160,seededAccounts:seed?seed.accounts.map(a=>({id:a.id,role:a.role,email:a.email})):[],backup:report.backup};
fs.writeFileSync(root+'/evidence/webprep-'+Date.now()+'.json',JSON.stringify(evidence,null,2),{flag:'wx'});console.log(JSON.stringify(evidence));
}finally{if(db)await db.close()}})().catch(e=>{console.log(JSON.stringify({failed:true,code:e.code||e.name,message:e.code==='ERR_ASSERTION'?e.message:'Stopped; inspect partial DDL before retry, no automatic cleanup'}));process.exitCode=1});
