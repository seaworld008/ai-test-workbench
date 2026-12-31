import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as graph from '../../src/codemap/php-graph.mjs';
import {buildDataFlow,lookupFlow} from '../../src/codemap/data-flow.mjs';
import {mergeLivingCodeMap} from '../../src/codemap/merger.mjs';
import {buildGraphImpactIndex} from '../../src/impact/graph-index.mjs';
import {buildFeatureMap} from '../../src/codemap/feature-map.mjs';
import {answerFlows} from '../../src/codemap/query-view.mjs';
import {extractPhpEndpointsAndEntities} from '../../src/codemap/php-extractor.mjs';

const src=(file,raw)=>({file:file+'.php',source:'<?php\n'+raw,tablePrefix:'t_',repo:'app'});
const byId=(g,id)=>g.nodes.find(n=>n.id===id);
const targets=(g,id)=>g.edges.filter(e=>e.fromId===id).map(e=>e.toId);
const factory=[
  src('Make',String.raw`namespace Catalog;
  class Make {
    static function choose($mode) {
      switch ($mode) {
        case 0:
        case 1: $o = new Local; break;
        default: $o = new External; break;
      }
      return $o;
    }
    static function single(){return new Local;}
    static function whereTo($mode){
      switch($mode){case 'blue': return new Local(); default: return new External();}
    }
  }`),
  src('Local','namespace Catalog; class Local {function reserve(){}}'),
  src('External','namespace Catalog; class External {function reserve(){}}'),
  src('Wrong','namespace Other; class External {function reserve(){}}'),
  src('Entry',String.raw`namespace Api;
    use Catalog\Make as Router;
    class Entry{
      function fixed(){ $obj=Router::choose(0); return $obj->reserve(); }
      function group(){ return Router::choose(1)->reserve(); }
      function other(){ $obj=Router::choose(3); $copy=$obj; return $copy->reserve(); }
      function dynamic($key){ $obj=Router::choose($key); return $obj->reserve(); }
      function text(){return Router::whereTo('blue')->reserve();}
      function distinct(){return Router::single()->reserve();}
      function secret(){return Router::whereTo('PRIVATEVALUE')->reserve();}
      function overwritten($input){$obj=Router::choose(0);$obj=$input;return $obj->reserve();}
      function ambiguous($key){if ($key){$o=new \Catalog\Local;}else{$o=new \Catalog\External;}return $o->reserve();}
    }`),
];

test('factories bind only a literal case or a unique return, retaining dynamic alternatives without leaking arguments',()=>{
 const g=graph.buildPhpGraph(factory);
 for(const [method,kind] of [['fixed','Local'],['group','Local'],['other','External'],['text','Local'],['distinct','Local']]){
   const hits=g.edges.filter(e=>e.fromId==='Entry.php#'+method&&e.toId.endsWith('#reserve'));
   assert.deepEqual(hits.map(e=>e.toId),[kind+'.php#reserve'],method);
   assert.equal(hits[0].evidence,'C');
   assert.equal(hits[0].via,'factory');
   assert.ok(hits[0].factoryId.startsWith('Make.php#'));
 }
 const ambiguous=byId(g,'Entry.php#dynamic').unresolved.find(x=>x.reason==='FACTORY_BRANCH');
 assert.deepEqual(ambiguous.candidates.sort(),['External.php#reserve','Local.php#reserve']);
 for(const which of ['dynamic','overwritten','ambiguous'])assert.ok(!targets(g,'Entry.php#'+which).some(t=>t.endsWith('#reserve')));
 assert.doesNotMatch(JSON.stringify(g),/PRIVATEVALUE/);
});

test('unresolved factories, conflicting return paths and nonliteral reassignment never become concrete dispatches',()=>{
 const g=graph.buildPhpGraph([...factory,
   src('Unsafe',String.raw`namespace Catalog; class Unsafe {
     static function make($n){ if ($n) return new Local(); return $n; }
     static function broken($k){switch($k){case 0:$r=new Local();default:$r=new External();}return $r;}
     function run($v){self::make($v)->reserve(); self::broken(0)->reserve();}
   }`)
 ]);
 assert.ok(!targets(g,'Unsafe.php#run').some(t=>t.endsWith('#reserve')));
 assert.ok(byId(g,'Unsafe.php#run').partial);
});

test('injected, inherited and aliased property receivers resolve to exact classes, not same-named neighbors',()=>{
 const g=graph.buildPhpGraph([
  src('Request','namespace Infra; class Request {function read(){}}'),
  src('Other','namespace Legacy; class Request {function read(){}}'),
  src('Base',String.raw`namespace App; use Infra\Request as R;
    class Base {
       /** @var R */ protected $request;
       protected R $client;
       public function __construct(R $arg){ $this->injected=$arg; }
    }`),
  src('Page',String.raw`namespace App; class Page extends Base {
    function byDoc(){return $this->request->read();}
    function typed(){return $this->client->read();}
    function injected(){ $alias=$this->injected; return $alias->read(); }
    function unknown($in){ $r=$in; return $r->read(); }
  }`),
 ]);
 for(const name of ['byDoc','typed','injected'])assert.deepEqual(targets(g,'Page.php#'+name),['Request.php#read']);
 assert.deepEqual(targets(g,'Page.php#unknown'),[]);
});

test('model() respects explicit names and table overrides across local variables and fluent chains',()=>{
 const g=graph.buildPhpGraph([
  src('application/admin/model/Item',String.raw`namespace app\admin\model; class Item extends \think\Model {protected $table='inventory';}`),
  src('application/common/model/Item',String.raw`namespace app\common\model; class Item extends \think\Model {protected $name='shared';}`),
  src('application/admin/controller/Catalog',String.raw`namespace app\admin\controller;
    class Catalog{
       function listRows(){return model('Item')->where('valid',1)->select();}
       function edit(){ $m=model('common/Item');return $m->save(); }
       function unknown($k){ return model($k)->select(); }
    }`)
 ]);
 const ops=name=>byId(g,'application/admin/controller/Catalog.php#'+name).signals.filter(s=>s.kind==='DB').map(s=>[s.table,s.operation,s.evidence]);
 assert.deepEqual(ops('listRows'),[['inventory','read','C']]);
 assert.deepEqual(ops('edit'),[['t_shared','write','C']]);
 assert.deepEqual(ops('unknown'),[]);
});

test('inherited FastAdmin actions use their actual public trait declaration and keep child model tables separate',()=>{
 const files=[
  src('Parent',String.raw`namespace app\common\controller; class Backend {use \Lib\Actions;}`),
  src('Actions',String.raw`namespace Lib; trait Actions {
    public function index(){return $this->model->where('valid',1)->select();}
    protected function del(){}
    private function multi(){}
    public function edit(){return $this->model->save();}
  }`),
  ...['Book','Desk'].flatMap(name=>[
    src('application/admin/model/'+name,'namespace app\\admin\\model; class '+name+' extends \\think\\Model {}'),
    src('application/admin/controller/'+name,'namespace app\\admin\\controller; use app\\common\\controller\\Backend; class '+name+
      ' extends Backend {function _initialize(){$this->model=new \\app\\admin\\model\\'+name+';} public function edit(){return 1;}}'),
  ])
 ];
 const backendEndpoints=files.flatMap(f=>extractPhpEndpointsAndEntities({relFile:f.file,text:f.source}).endpoints);
 const phpGraph=graph.buildPhpGraph(files);
 const index={phpGraph,backendEndpoints};
 const cm=mergeLivingCodeMap(null,{sourceIndex:index});
 const fm=buildFeatureMap({codeMap:cm,phpGraph});
 const flow=buildDataFlow(index,cm,fm,{},[]);
 const entry=path=>flow.endpoints.find(e=>e.api==='ANY /admin/'+path);
 assert.deepEqual(entry('book/index').methodIds,['Actions.php#index']);
 assert.equal(entry('book/index').evidence,'C');
 assert.equal(entry('book/index').implementation.file,'Actions.php');
 assert.equal(entry('book/index').implementation.line,3);
 assert.deepEqual(entry('desk/del').methodIds,[]);
 assert.deepEqual(entry('desk/multi').methodIds,[]);
 assert.deepEqual(entry('desk/edit').methodIds,['application/admin/controller/Desk.php#edit']);
 assert.equal(flow.summary.endpointsInherited,2);
 assert.deepEqual(cm.apis['ANY /admin/book/index'].linkedDbTables,['t_book']);
 assert.deepEqual(cm.apis['ANY /admin/desk/index'].linkedDbTables,['t_desk']);
 assert.deepEqual(cm.apis['ANY /admin/desk/edit'].linkedDbTables,[]);
 assert.equal(fm.actions.find(a=>a.api==='ANY /admin/book/index').evidence,'C');
 assert.deepEqual(lookupFlow(flow,'Actions#index').endpoints.map(e=>e.api).sort(),['ANY /admin/book/index','ANY /admin/desk/index']);
 for(const query of ['/admin/book/index','Book#index','t_book']){
   const q=lookupFlow(flow,query);
   assert.deepEqual(q.seedIds,['Actions.php#index'],query);
   assert.deepEqual(q.paths.map(p=>p.api),['ANY /admin/book/index'],query);
   assert.equal(q.matchEvidence,'C');
   assert.deepEqual(answerFlows(flow,fm,[query],{}).flowQuery.actions.map(a=>a.api),['ANY /admin/book/index']);
 }
 const graphIndex=buildGraphImpactIndex(index,null,cm);
 assert.deepEqual(graphIndex.controllerEndpoints['Actions.php#index'].map(ep=>ep.path).sort(),['/admin/book/index','/admin/desk/index']);
});

test('class factories returning a single static instance and literal model fields keep class scope',()=>{
 const g=graph.buildPhpGraph([
  src('Runtime',String.raw`namespace Support;
    class Runtime{
      static function instance(){if(!self::$instance){self::$instance=new static();}return self::$instance;}
      function load(){}
    }`),
  src('application/admin/model/Desk',String.raw`namespace app\admin\model;
    class Desk extends \think\Model {protected $name='rooms'; function stock(){}}`),
  src('application/admin/controller/Desk',String.raw`namespace app\admin\controller;
    class Desk {
      function _initialize(){$this->model=model('Desk');}
      function load(){return \Support\Runtime::instance()->load();}
      function find(){return $this->model->find();}
      function stats(){return model('Desk')->stock();}
    }`),
 ]);
 const prefix='application/admin/controller/Desk.php#';
 assert.ok(targets(g,prefix+'load').includes('Runtime.php#load'));
 assert.ok(targets(g,prefix+'stats').includes('application/admin/model/Desk.php#stock'));
 assert.ok(byId(g,prefix+'find').signals.some(s=>s.table==='t_rooms'&&s.operation==='read'));
});

test('serialized PHP file units re-resolve after edits, retaining neither tokens nor raw arguments',()=>{
 const units=factory.map(f=>({file:f.file,repo:f.repo,unit:graph.extractPhpUnit(f)}));
 const encoded=JSON.stringify(units);
 assert.doesNotMatch(encoded,/PRIVATEVALUE|\$obj=Router|\bblue\b/);
 const g=graph.buildPhpGraph(units);
 assert.deepEqual(g,graph.buildPhpGraph(factory));
 assert.equal(JSON.stringify(units),encoded);
 const removed=graph.buildPhpGraph(units.filter(f=>f.file!=='Local.php'));
 assert.ok(!targets(removed,'Entry.php#fixed').some(id=>id.includes('#reserve')));
 assert.equal(JSON.stringify(units),encoded);
});
test('late-bound singleton and overlapping class declarations never bind to an unrelated base class',()=>{
 const files=[
   src('Base','class Base { static function instance(){if(!self::$s){self::$s=new static();} return self::$s;} function save(){} }'),
   src('Derived','class Derived extends Base {function save(){}}'),
   src('Call','class Call {function send(){return Derived::instance()->save();} function unknown(){return Missing::make("PRIVATE")->save();}}'),
 ];
 const g=graph.buildPhpGraph(files);
 assert.ok(!targets(g,'Call.php#send').includes('Base.php#save'));
 assert.ok(!targets(g,'Call.php#unknown').some(id=>id.endsWith('#save')));
 assert.equal(byId(g,'Call.php#unknown').unresolved[0].evidence,'UNKNOWN');
 assert.doesNotMatch(JSON.stringify(files.map(graph.extractPhpUnit)),/PRIVATE/);
 const conflicting=graph.buildPhpGraph([...files,src('Other','class Derived extends Base {function save(){}}')]);
 assert.ok(!targets(conflicting,'Call.php#send').some(id=>id.endsWith('#save')));
});

test('union, intersection and grouped PHP argument types cannot resolve to the last type',()=>{
 const g=graph.buildPhpGraph([
  src('North','namespace Dock; class North {function write(){}}'),
  src('South','namespace Dock; class South {function write(){}}'),
  src('Unrelated','class Unrelated {function write(){}}'),
  src('Dispatch',String.raw`namespace UseCase;
   use Dock\North as A;
   use Dock\South as B;
   class Dispatch {
     function union(A|B $service){return $service->write();}
     function intersect(A&B $service){return $service->write();}
     function grouped((A&B)|null $service){$alias=$service;return $alias->write();}
     function ref(A &$service){return $service->write();}
     function nullable(?B $service){return $service?->write();}
   }`),
 ]);
 for(const name of ['union','intersect','grouped']){
   const id='Dispatch.php#'+name;
   assert.deepEqual(targets(g,id),[],name);
   const node=byId(g,id);
   assert.equal(node.partial,true);
   assert.equal(node.unresolved[0].evidence,'UNKNOWN');
   assert.deepEqual(node.unresolved[0].candidates.sort(),['North.php#write','South.php#write']);
 }
 assert.deepEqual(targets(g,'Dispatch.php#ref'),['North.php#write']);
 assert.deepEqual(targets(g,'Dispatch.php#nullable'),['South.php#write']);
});

test('late dispatch refuses competing overrides and never propagates a parent write as definitive',()=>{
 const files=[
  src('BaseStore',`class BaseStore {
    public function work(){return $this->persist();}
    public function defer(){return static::persist();}
    public function direct(){return self::persist();}
    public function fixed(){return $this->hidden();}
    public function closed(){return $this->guard();}
    private function hidden(){}
    final protected function guard(){}
    protected function persist(){return Db::name('old_data')->insert([]);}
  }`),
  src('Middle','class Middle extends BaseStore {}'),
  src('Child',`class Child extends Middle {
    public function show(){return $this->work();}
    public function pinned(){return parent::persist();}
    public function hidden(){}
    protected function persist(){return Db::name('new_data')->insert([]);}
  }`)
 ];
 const g=graph.buildPhpGraph(files);
 for(const name of ['work','defer']){
   const id='BaseStore.php#'+name;
   assert.deepEqual(targets(g,id),[],name);
   const gap=byId(g,id).unresolved[0];
   assert.equal(gap.evidence,'UNKNOWN');
   assert.deepEqual(gap.candidates.sort(),['BaseStore.php#persist','Child.php#persist']);
 }
 assert.deepEqual(targets(g,'Child.php#show'),['BaseStore.php#work']);
 assert.deepEqual(targets(g,'Child.php#pinned'),['BaseStore.php#persist']);
 assert.deepEqual(targets(g,'BaseStore.php#direct'),['BaseStore.php#persist']);
 assert.deepEqual(targets(g,'BaseStore.php#fixed'),['BaseStore.php#hidden']);
 assert.deepEqual(targets(g,'BaseStore.php#closed'),['BaseStore.php#guard']);
 const flow=buildDataFlow({phpGraph:g},{apis:{}},{},{},[]);
 assert.deepEqual(lookupFlow(flow,'Child#show').writePaths,[]);
 const units=files.map(f=>({file:f.file,repo:f.repo,unit:graph.extractPhpUnit(f)}));
 assert.deepEqual(targets(graph.buildPhpGraph(units.slice(0,2)),'BaseStore.php#work'),['BaseStore.php#persist']);
});

test('one trait used by unrelated classes retains both overrides as candidates',()=>{
 const g=graph.buildPhpGraph([
  src('Shared','trait Shared { function run(){return $this->send();} }'),
  src('A','class A {use Shared; function send(){}}'),
  src('B','class B {use Shared; function send(){}}'),
  src('C','class C {function send(){}}'),
 ]);
 assert.deepEqual(targets(g,'Shared.php#run'),[]);
 assert.deepEqual(byId(g,'Shared.php#run').unresolved[0].candidates.sort(),['A.php#send','B.php#send']);
});
