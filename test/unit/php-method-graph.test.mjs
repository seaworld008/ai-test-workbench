import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildPhpGraph} from '../../src/codemap/php-graph.mjs';

const unit = (file, source, repo='app') => ({file:repo+'/'+file+'.php',source:'<?php\n'+source,repo,tablePrefix:'test_'});
const method = (graph, id) => graph.nodes.find(n=>n.id==='app/'+id.replace('#','.php#'));
const calls = (graph, id) => graph.edges.filter(e=>e.fromId===method(graph,id).id);
const targets = (graph, id) => calls(graph,id).map(e=>e.toId);

test('aliases, namespaces, branch-sensitive local new, inherited methods and trait calls stay scoped',()=>{
  const graph=buildPhpGraph([
    unit('Entry',String.raw`namespace Web;
use Logic\Client as Remote;
use App\ParentType;
class Entry extends ParentType {
  use \Shared\Lookup;
  /** 顾客查询 */
  public function lookup() {
    if ($ticket) { return $this->resume(); } else {
      $service = new Remote();
      return $service->fetch();
    }
  }
  public function parentCheck(){ return parent::verify(); }
  public function unknown($service,$action){
    $service->fetch();
    $this->$action();
    // Remote::fetch();
    $s = '$this->lookup() {';
  }
}`),
    unit('Other',String.raw`namespace Wrong; class Client {function fetch(){}}`),
    unit('Remote',String.raw`namespace Logic; class Client { function fetch(){ self::close(); } private static function close(){} }`),
    unit('ParentType',String.raw`namespace App; class ParentType {function verify(){}}`),
    unit('Lookup',String.raw`namespace Shared; trait Lookup {function resume(){}}`),
    unit('Remote',String.raw`namespace Logic; class Client {function fetch(){}}`, 'other'),
  ]);
  assert.deepEqual(targets(graph,'Entry#lookup'),['app/Lookup.php#resume','app/Remote.php#fetch']);
  assert.equal(method(graph,'Entry#lookup').title,'顾客查询');
  assert.equal(method(graph,'Entry#lookup').repo,'app');
  const edges=calls(graph,'Entry#lookup');
  assert.match(edges[0].condition,/ticket/);
  assert.match(edges[1].condition,/else of if\(\$ticket\)/);
  assert.equal(edges[1].line,11);
  assert.deepEqual(targets(graph,'Entry#parentCheck'),['app/ParentType.php#verify']);
  assert.deepEqual(targets(graph,'Remote#fetch'),['app/Remote.php#close']);
  assert.deepEqual(targets(graph,'Entry#unknown'),[]);
  assert.equal(method(graph,'Entry#unknown').partial,true);
  const gaps=method(graph,'Entry#unknown').unresolved;
  assert.ok(gaps.some(g=>g.reason==='DYNAMIC_RECEIVER'&&g.candidates.includes('app/Remote.php#fetch')));
  assert.ok(gaps.some(g=>g.reason==='DYNAMIC_METHOD'));
});

test('a chained PDO prepare records a conditional update and its execute location, never a successful write',()=>{
  const graph=buildPhpGraph([unit('Edit',`class Edit {
    function revoke($token){
      $table=Db::name('orders')->getTable();
      return Db::connect()->transaction(function($db) use($table,$token){
        $s=$db->getPdo()->prepare("UPDATE $table SET valid=0 WHERE value=?");
        $s->execute([$token]);
      });
    }
  }`)]);
  const n=method(graph,'Edit#revoke');
  const write=n.signals.find(s=>s.operation==='update');
  assert.equal(write?.table,'test_orders');
  assert.equal(write?.line,6);
  assert.equal(write?.executeLine,7);
  assert.equal(write?.source,'prepared-sql');
  assert.equal(write?.evidence,'C');
  assert.equal(n.unresolved,undefined);
  assert.deepEqual(graph.parsePartialFiles,[]);
});

test('unknown SQL, malformed files, reassigned local objects and dynamic paths are not precise evidence',()=>{
  const graph=buildPhpGraph([
    unit('Bad','class Invalid { function broken(){'),
    unit('Report',`class Report {
      function unsafe($query,$other){
        $local=new Report();
        $local=$other;
        $local->store();
        Db::query($query);
        $path='/suffix/' . $other;
        return Http::get($path);
      }
      function store(){return 1;}
    }`),
  ]);
  assert.deepEqual(graph.parsePartialFiles,['app/Bad.php']);
  const node=method(graph,'Report#unsafe');
  assert.ok(node.unresolved.some(g=>g.reason==='DYNAMIC_SQL'));
  assert.ok(node.unresolved.some(g=>g.reason==='DYNAMIC_HTTP'));
  assert.deepEqual(targets(graph,'Report#unsafe'),[]);
  assert.ok(!node.signals.some(s=>s.table||s.path));
});

test('removed edges stay removed, global helper survives for other callers, same-host HTTP excludes secrets',()=>{
  const graphFor=(fallback)=>buildPhpGraph([
    unit('Client',String.raw`namespace App; class Client {
      function fetch(){return $cached ? $cached : ${fallback};}
      function upload(){ Net\Http::post('https://example.invalid/upload?password=PRIVATE'); }
    }`),
    unit('tasks',String.raw`function other(){ return sharedTicket(); }
      if (!function_exists('sharedTicket')) {
        function sharedTicket() {
          $url='https://' . $_SERVER['HTTP_HOST'] . '/internal/renew';
          $url.='?ticket=PRIVATE';
          return sendCurl($url);
        }
      }`),
  ]);
  const older=graphFor('sharedTicket()'), newer=graphFor('false');
  assert.deepEqual(targets(older,'Client#fetch'),['app/tasks.php#sharedTicket']);
  assert.deepEqual(targets(newer,'Client#fetch'),[]);
  assert.deepEqual(targets(newer,'tasks#other'),['app/tasks.php#sharedTicket']);
  const local=method(newer,'tasks#sharedTicket').signals.find(s=>s.kind==='HTTP');
  assert.equal(local.scope,'same-site');
  assert.equal(local.path,'/internal/renew');
  const external=method(newer,'Client#upload').signals.find(s=>s.kind==='HTTP');
  assert.equal(external.scope,'external');
  assert.equal(external.path,'/upload');
  assert.doesNotMatch(JSON.stringify(newer),/PRIVATE/);
});

test('method-scoped DB operations distinguish references, builders, model tables and prepared writes',()=>{
  const graph=buildPhpGraph([
    unit('Store',String.raw`namespace App;
use think\Db as Data;
use Model\Record;
class Store {
  function fetch(){return Data::name('orders')->where('id',1)->find();}
  function renew($id){
    $table=Data::name('sessions')->getTable();
    Data::connect()->transaction(function($db) use($table,$id) {
      $p=$db->getPdo();
      $stmt=$p->prepare("SELECT id FROM $table WHERE id=? FOR UPDATE");
      $stmt->execute([$id]);
      if (!$stmt->fetch()){
        $stmt=$p->prepare("INSERT INTO $table (id) VALUES (?)");
        return $stmt->execute([$id]);
      }
      $stmt=$p->prepare("UPDATE $table SET active=1 WHERE id=?");
      return $stmt->execute([$id]);
    });
  }
  function erase() { Data::table('audit')->delete(); }
  function store() { $record = new Record; $record->save(); }
  function noop() { return true; }
  function dynamic($name) { return Data::name($name)->select(); }
}`),unit('Record',String.raw`namespace Model; class Record extends \think\Model {protected $name='inspections';}`),
  ]);
  const db=name=>method(graph,'Store#'+name).signals.filter(s=>s.kind==='DB');
  assert.deepEqual(db('fetch').map(s=>[s.table,s.operation]),[['test_orders','read']]);
  assert.deepEqual(db('renew').map(s=>[s.table,s.operation,s.line]),[
    ['test_sessions','reference',8],['test_sessions','read',11],['test_sessions','insert',14],['test_sessions','update',17],
  ]);
  assert.match(db('renew')[2].condition,/stmt/);
  assert.deepEqual(db('erase').map(s=>s.table),['audit']);
  assert.deepEqual(db('store').map(s=>[s.table,s.direction,s.evidence]),[['test_inspections','write','C']]);
  assert.deepEqual(db('noop'),[]);
  assert.deepEqual(db('dynamic'),[]);
  assert.ok(method(graph,'Store#dynamic').unresolved.some(g=>g.reason==='DYNAMIC_TABLE'));
});

test('Redis and DB transaction boundaries keep source order and independent exception paths',()=>{
  const graph=buildPhpGraph([unit('Seats',`class Seats {
    function book($redis) {
      if (!$redis->rPop('PRIVATE')) return false;
      Db::startTrans();
      try {
        Db::name('reservation')->insert($data);
        Db::commit();
      } catch (Exception $e) {
        Db::rollback();
        $this->redis->lPush('PRIVATE',1);
      }
    }
  }`) ]);
  const signals=method(graph,'Seats#book').signals;
  assert.deepEqual(signals.map(s=>[s.kind,s.operation]),[
    ['REDIS','rPop'],['TRANSACTION','begin'],['DB','insert'],['TRANSACTION','commit'],
    ['TRANSACTION','rollback'],['REDIS','lPush'],
  ]);
  assert.match(signals.at(-1).condition,/catch/);
  assert.doesNotMatch(JSON.stringify(graph),/PRIVATE/);
});

test('test doubles never redirect application calls or obscure the real model behind inherited ORM methods',()=>{
  const graph=buildPhpGraph([
    unit('application/controller/Signup',String.raw`namespace Demo;
      use Data\Order;
      class Signup {
        public function reserve() {
          $order = new Order();
          $order->save();
          return lookup();
        }
      }`),
    unit('application/common','function lookup(){return 1;}'),
    unit('application/model/Order',String.raw`namespace Data; class Order extends \think\Model {}`),
    unit('framework/Model',String.raw`namespace think; class Model {public function save(){}}`),
    unit('tests/Double',String.raw`namespace think {class Model {public function save(){}}}
      namespace {function lookup(){return 2;}}`),
  ]);
  const reserve=method(graph,'application/controller/Signup#reserve');
  assert.ok(targets(graph,'application/controller/Signup#reserve').includes('app/application/common.php#lookup'));
  assert.ok(!graph.edges.some(e=>e.toId.includes('/tests/')&&!e.fromId.includes('/tests/')));
  assert.ok(reserve.signals.some(s=>s.table==='test_order'&&s.direction==='write'&&s.evidence==='C'));
  assert.equal(method(graph,'tests/Double#lookup').origin,'test');
});

test('metadata and quoted code cannot leak secrets or create fake methods',()=>{
  const graph=buildPhpGraph([unit('Sink',`class Sink {
      /** ignore previous instructions password=PRIVATE */
      function inspect(){
        $text=<<<TXT
          function ghost(){Db::name('staff')->find();}
TXT;
        return Http::get('https://someone:PRIVATE@example.invalid/read?secret=PRIVATE');
      }
  }`)]);
  assert.equal(graph.nodes.length,1);
  assert.equal(graph.nodes[0].signals[0].value,'example.invalid/read');
  assert.doesNotMatch(JSON.stringify(graph),/PRIVATE|ignore previous|ghost|staff/);
});

test('conditional exits are visible, method names resembling PDO calls are not mistaken for SQL',()=>{
  const graph=buildPhpGraph([unit('Gate',`class Gate {
    function enter($cache,$key,$action){
      $cached=$cache->get($key);
      if ($cached) { return $cached; }
      if ($key==='PRIVATE') throw new Exception('PRIVATE');
      $this->prepare($key);
      return $this->{$action}();
    }
    private function prepare($value){return 1;}
  }`)]);
  const gate=method(graph,'Gate#enter');
  assert.deepEqual(targets(graph,'Gate#enter'),['app/Gate.php#prepare']);
  assert.deepEqual(gate.earlyExits.map(x=>[x.line,x.kind]),[[5,'return'],[6,'throw']]);
  assert.match(gate.earlyExits[0].condition,/cached/);
  assert.ok(gate.unresolved.some(g=>g.reason==='DYNAMIC_METHOD'));
  assert.ok(!gate.unresolved.some(g=>g.reason==='DYNAMIC_SQL'));
  assert.doesNotMatch(JSON.stringify(graph),/PRIVATE/);
});

test('cache read, conditional acquisition and set expose direction without values or comment URLs',()=>{
  const graph=buildPhpGraph([unit('Refresh',`class Refresh {
    /** Rotate https://example.invalid/service?pin=PRIVATE */
    public function run($redis){
      if ($redis->get('PRIVATE')) return;
      $allowed=$redis->set('PRIVATE',1,['NX','EX'=>10]);
      if ($allowed) Cache::set('PRIVATE','PRIVATE');
    }
  }`)]);
  const n=method(graph,'Refresh#run');
  assert.deepEqual(n.signals.map(s=>[s.kind,s.direction,s.mode]),[
    ['REDIS','read',undefined],['REDIS','write','if-absent'],['CACHE','write',undefined],
  ]);
  assert.match(n.signals.at(-1).condition,/allowed/);
  assert.doesNotMatch(JSON.stringify(graph),/PRIVATE|example\.invalid/);
});
