const test = require('node:test');
const assert = require('node:assert/strict');
const { createLoyaltyMembershipController } = require('../src/controllers/loyaltyMembershipController');
const router = require('../src/routes/loyaltyRoutes');
const { requireAdmin } = require('../src/middleware/adminMiddleware');

const rules = [
    { tier_key:'member',tier_name:'Thành viên',min_points:0,max_points_exclusive:100,tier_multiplier:'1.0000',sort_order:1 },
    { tier_key:'silver',tier_name:'Bạc',min_points:100,max_points_exclusive:300,tier_multiplier:'1.1000',sort_order:2 },
    { tier_key:'gold',tier_name:'Vàng',min_points:300,max_points_exclusive:600,tier_multiplier:'1.2000',sort_order:3 },
    { tier_key:'diamond',tier_name:'Kim cương',min_points:600,max_points_exclusive:null,tier_multiplier:'1.5000',sort_order:4 },
];
const clone = value => JSON.parse(JSON.stringify(value));
const request = (params={},body={},query={},user={id:7,role:'admin'}) => ({params,body,query,user});
function response(){return {statusCode:200,body:null,status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;}};}

function harness({earned=[50,100,250,350,650], failAt=null, serializeConfig=false}={}){
    const state={configs:new Map([['demo',{version:1,updated_by:null}],['production',{version:1,updated_by:null}]]),
        rules:new Map([['demo',clone(rules)],['production',clone(rules)]]),history:[],earned:[...earned],calls:[],commits:0,rollbacks:0};
    let lockTail=Promise.resolve();
    const acquire=async()=>{let unlock;const previous=lockTail;lockTail=new Promise(resolve=>{unlock=resolve;});await previous;return unlock;};
    const database={async getConnection(){
        let unlock=null;let before=null;let locked=false;
        return {
            async beginTransaction(){},
            async execute(sql,params=[]){
                state.calls.push({sql,params});
                if(sql.includes('SELECT config_version FROM loyalty_membership_configs')&&sql.includes('FOR UPDATE')){
                    if(serializeConfig){unlock=await acquire();locked=true;}
                    before={version:new Map([...state.configs].map(([env,row])=>[env,{...row}])),rules:new Map([...state.rules].map(([env,rows])=>[env,clone(rows)])),history:clone(state.history)};
                    const row=state.configs.get(params[0]);return [[row?{config_version:row.version}:undefined].filter(Boolean)];
                }
                if(sql.includes('SELECT total_earned_points FROM loyalty_accounts'))return [state.earned.map(total_earned_points=>({total_earned_points}))];
                if(sql.includes('SELECT full_name FROM users'))return [[{full_name:'Admin kiểm thử'}]];
                if(sql.startsWith('UPDATE loyalty_membership_configs')){
                    if(failAt==='config_update')throw Object.assign(new Error('mock config update failure'),{code:'MOCK_UPDATE'});
                    const config=state.configs.get(params[2]);config.version=params[0];config.updated_by=params[1];return [{affectedRows:1}];
                }
                if(sql.startsWith('DELETE FROM loyalty_membership_tier_rules')){state.rules.set(params[0],[]);return [{affectedRows:4}];}
                if(sql.startsWith('INSERT INTO loyalty_membership_tier_rules')){
                    state.rules.get(params[0]).push({environment:params[0],tier_key:params[1],tier_name:params[2],min_points:Number(params[3]),
                        max_points_exclusive:params[4]==null?null:Number(params[4]),tier_multiplier:String(params[5]),sort_order:Number(params[6])});
                    return [{affectedRows:1}];
                }
                if(sql.startsWith('INSERT INTO loyalty_membership_config_history')){
                    if(failAt==='history')throw Object.assign(new Error('mock audit failure'),{code:'MOCK_AUDIT'});
                    state.history.push({environment:params[0],config_version:params[1],changed_by_user_id:params[2],changed_by_name_snapshot:params[3],
                        before_snapshot:params[4],after_snapshot:params[5],customers_upgraded:params[6],customers_downgraded:params[7],customers_unchanged:params[8]});
                    return [{affectedRows:1}];
                }
                throw new Error(`Unexpected controller SQL: ${sql}`);
            },
            async commit(){state.commits++;if(locked)unlock?.();locked=false;},
            async rollback(){state.rollbacks++;if(before){state.configs=before.version;state.rules=before.rules;state.history=before.history;}if(locked)unlock?.();locked=false;},
            release(){if(locked)unlock?.();locked=false;},
        };
    },async execute(sql,params=[]){state.calls.push({sql,params});if(sql.includes('FROM loyalty_membership_config_history'))return [clone(state.history.filter(row=>row.environment===params[0]))];throw new Error(`Unexpected pool SQL: ${sql}`);}};
    const service={tiersEnabled:()=>true,assertTierSchemaReady:async()=>{},readTierConfig:async(_connection,environment)=>({
        version:state.configs.get(environment)?.version||0,rules:clone(state.rules.get(environment)||[]),
    })};
    return {state,controller:createLoyaltyMembershipController({database,loyaltyService:service})};
}

async function preview(h,environment='demo',tiers=rules){
    const res=response();await h.controller.previewMembershipConfig(request({environment},{tiers}),res);
    if(res.statusCode!==200||!res.body?.success)throw new Error(`Preview failed: ${JSON.stringify(res.body)}`);
    return res;
}
function saveBody(previewResponse,tiers=rules,expected=1){return {tiers,expected_version:expected,preview_impact:previewResponse.body.data.impact,
    preview_fingerprint:previewResponse.body.data.preview_fingerprint};}

test('Admin can read current configuration and version history for the requested environment',async()=>{
    const h=harness();h.state.history.push({environment:'demo',config_version:1,changed_by_name_snapshot:'Khởi tạo'});
    const res=response();await h.controller.getMembershipConfig(request({}, {}, {environment:'demo'}),res);
    assert.equal(res.statusCode,200);assert.equal(res.body.data.environment,'demo');assert.equal(res.body.data.config_version,1);
    assert.equal(res.body.data.tiers.length,4);assert.equal(res.body.data.history.length,1);
});

test('preview counts customers moving up, down and staying without writing',async()=>{
    const h=harness({earned:[50,95,100,250,350,650]});
    const proposed=clone(rules);proposed[0].max_points_exclusive=90;proposed[1].min_points=90;
    const up=await preview(h,'demo',proposed);assert.equal(up.statusCode,200);assert.deepEqual(up.body.data.impact,{upgraded:1,downgraded:0,unchanged:5});
    const proposedDown=clone(rules);proposedDown[0].max_points_exclusive=110;proposedDown[1].min_points=110;
    const down=await preview(h,'demo',proposedDown);assert.deepEqual(down.body.data.impact,{upgraded:0,downgraded:1,unchanged:5});
    assert.equal(h.state.commits,0);assert.equal(h.state.rollbacks,0);assert.equal(h.state.calls.some(call=>/UPDATE loyalty_accounts|loyalty_point_transactions|vouchers|loyalty_redemptions/.test(call.sql)),false);
});

test('valid preview then save persists exact version, actor, before/after snapshots and counts',async()=>{
    const h=harness();const proposed=clone(rules);proposed[1].tier_name='Bạc Plus';
    const p=await preview(h,'demo',proposed);const res=response();
    await h.controller.saveMembershipConfig(request({environment:'demo'},saveBody(p,proposed),{}, {id:7,role:'admin'}),res);
    assert.equal(res.statusCode,200);assert.equal(res.body.data.config_version,2);assert.equal(h.state.configs.get('demo').updated_by,7);
    assert.equal(h.state.history.length,1);assert.equal(h.state.history[0].config_version,2);assert.equal(h.state.history[0].changed_by_user_id,7);
    assert.equal(h.state.history[0].changed_by_name_snapshot,'Admin kiểm thử');assert.ok(h.state.history[0].before_snapshot.includes('Thành viên'));
    assert.ok(h.state.history[0].after_snapshot.includes('Bạc Plus'));assert.deepEqual(h.state.history[0].customers_upgraded,0);
    assert.equal(h.state.commits,1);assert.equal(h.state.rollbacks,0);
    assert.equal(h.state.calls.some(call=>/UPDATE loyalty_accounts|INSERT INTO loyalty_point_transactions|vouchers|loyalty_redemptions/.test(call.sql)),false);
});

test('invalid tier rules and missing preview confirmation are rejected before opening a transaction',async()=>{
    const h=harness();const invalid=clone(rules);invalid[1].min_points=101;
    const badPreview=response();await h.controller.previewMembershipConfig(request({environment:'demo'},{tiers:invalid}),badPreview);assert.equal(badPreview.statusCode,400);
    const badSave=response();await h.controller.saveMembershipConfig(request({environment:'demo'},{tiers:rules,expected_version:1}),badSave);
    assert.equal(badSave.statusCode,400);assert.equal(h.state.commits,0);assert.equal(h.state.rollbacks,0);
});

test('stale expected_version returns conflict and leaves state untouched',async()=>{
    const h=harness();const p=await preview(h);const res=response();
    await h.controller.saveMembershipConfig(request({environment:'demo'},saveBody(p,rules,0)),res);
    assert.equal(res.statusCode,400);const stale=response();await h.controller.saveMembershipConfig(request({environment:'demo'},saveBody(p,rules,2)),stale);
    assert.equal(stale.statusCode,409);assert.equal(stale.body.code,'MEMBERSHIP_TIER_VERSION_CONFLICT');assert.equal(h.state.configs.get('demo').version,1);assert.equal(h.state.commits,0);
});

test('save recalculates impact instead of trusting stale preview counts or fingerprint',async()=>{
    const h=harness({earned:[50,100,250,350,650]});const proposed=clone(rules);proposed[0].max_points_exclusive=90;proposed[1].min_points=90;
    const p=await preview(h,'demo',proposed);h.state.earned.push(95);const res=response();
    await h.controller.saveMembershipConfig(request({environment:'demo'},saveBody(p,proposed)),res);
    assert.equal(res.statusCode,409);assert.equal(res.body.code,'MEMBERSHIP_TIER_PREVIEW_STALE');assert.equal(h.state.configs.get('demo').version,1);assert.equal(h.state.commits,0);
});

test('two Admin saves with the same expected version serialize; only one commits',async()=>{
    const h=harness({serializeConfig:true});const p=await preview(h);const body=saveBody(p);
    const requests=await Promise.all([1,2].map(id=>{const res=response();return h.controller.saveMembershipConfig(request({environment:'demo'},body,{}, {id,role:'admin'}),res).then(()=>res);}));
    assert.deepEqual(requests.map(res=>res.statusCode).sort(),[200,409]);assert.equal(h.state.configs.get('demo').version,2);assert.equal(h.state.history.length,1);
});

test('audit insert failure and config update failure each roll back the whole save',async t=>{
    for(const failAt of ['history','config_update'])await t.test(failAt,async()=>{
        const h=harness({failAt});const p=await preview(h);const res=response();
        await h.controller.saveMembershipConfig(request({environment:'demo'},saveBody(p)),res);
        assert.equal(res.statusCode,500);assert.equal(h.state.configs.get('demo').version,1);assert.deepEqual(h.state.rules.get('demo'),rules);
        assert.equal(h.state.history.length,0);assert.equal(h.state.rollbacks,1);assert.equal(h.state.commits,0);
    });
});

test('Demo and Production configurations stay isolated',async()=>{
    const h=harness();const proposed=clone(rules);proposed[0].max_points_exclusive=90;proposed[1].min_points=90;
    const p=await preview(h,'demo',proposed);const res=response();await h.controller.saveMembershipConfig(request({environment:'demo'},saveBody(p,proposed)),res);
    assert.equal(res.statusCode,200);assert.equal(h.state.configs.get('demo').version,2);assert.equal(h.state.configs.get('production').version,1);
    assert.deepEqual(h.state.rules.get('production'),rules);assert.equal(h.state.history[0].environment,'demo');
});

test('Customer role is rejected by Admin middleware and all tier Admin routes retain both guards',()=>{
    let nextCalled=false;const res=response();requireAdmin({user:{id:9,role:'customer'}},res,()=>{nextCalled=true;});
    assert.equal(res.statusCode,403);assert.equal(nextCalled,false);
    const paths=['/admin/membership-tiers','/admin/membership-tiers/:environment/preview','/admin/membership-tiers/:environment'];
    for(const path of paths){const route=router.stack.find(layer=>layer.route?.path===path)?.route;assert.ok(route,path);const names=route.stack.map(layer=>layer.handle.name);assert.equal(names[0],'verifyToken');assert.equal(names[1],'requireAdmin');}
});

test('feature flag disabled refuses Admin tier endpoints before database access',async()=>{
    let connections=0;const database={async getConnection(){connections++;throw new Error('must not connect');}};
    const service={tiersEnabled:()=>false};const controller=createLoyaltyMembershipController({database,loyaltyService:service});
    for(const [handler,req] of [[controller.getMembershipConfig,request({}, {}, {environment:'demo'})],
        [controller.previewMembershipConfig,request({environment:'demo'},{tiers:rules})],
        [controller.saveMembershipConfig,request({environment:'demo'},{})]]){
        const res=response();await handler(req,res);assert.equal(res.statusCode,404);assert.equal(res.body.code,'MEMBERSHIP_TIERS_DISABLED');
    }
    assert.equal(connections,0);
});
