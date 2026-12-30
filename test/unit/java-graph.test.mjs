import assert from 'node:assert/strict';
import test from 'node:test';
import { buildJavaGraph, extractJavaUnit, createJavaChainResolver } from '../../src/codemap/java-graph.mjs';
import { extractJavaMetadata, stripJavaComments } from '../../src/codemap/spring-extractor.mjs';
import { buildGraphImpactIndex, evaluateGraphAssistedImpact } from '../../src/impact/graph-index.mjs';
import { serializeGraphImpactIndex, hydrateGraphImpactIndex } from '../../src/impact/graph-index-codec.mjs';
function fixture(files, more = {}) {
  const javaFileInfos = {};
  for (const [f, text] of Object.entries(files)) javaFileInfos[f] = {
    ...extractJavaMetadata(f, stripJavaComments(text)), methodUnit: extractJavaUnit(f, text),
  };
  const src = { javaFileInfos, ...more };
  src.javaGraph = buildJavaGraph(src);
  return src;
}
test('Java methods keep ranges, overloaded ids, interface dispatch, calls and no comment/string ghosts', () => {
  const files = {
    'Endpoint.java': '@RestController class Endpoint { @Resource Store store; public void run() { store.save("x"); } }',
    'Store.java': 'interface Store { void save(String value); }',
    'StoreImpl.java': String.raw`/* first
second */
class StoreImpl implements Store {
  @Override
  public void save(
       @Valid String value
  ) throws IOException {
    // wrong();
    String x = "ghost() }";
    this.persist(value);
  }
  private void persist(String value) { }
  private void persist(String value, String mode) { }
  private void wrong() {}
  private void ghost() {}
}`
  };
  const {javaGraph:g} = fixture(files);
  assert.deepEqual(g.nodes.filter(n => n.file==='StoreImpl.java').map(n=>[n.name,n.startLine,n.endLine]),[
    ['save',5,11],['persist',12,12],['persist',13,13],['wrong',14,14],['ghost',15,15]
  ]);
  assert.equal(g.edges.some(e=>e.fromId==='Endpoint.java#run' && e.toId==='Store.java#save'),true);
  assert.equal(g.edges.some(e=>e.fromId==='Store.java#save' && e.toId==='StoreImpl.java#save'),true);
  assert.deepEqual(g.edges.filter(e=>e.fromId==='StoreImpl.java#save').map(e=>e.toId),['StoreImpl.java#persist@12']);
  assert.equal(JSON.stringify(g).includes('first'),false);
  assert.deepEqual(g,fixture(Object.fromEntries(Object.entries(files).reverse())).javaGraph);
});
test('Java jobs, RPC, XML method tables, ORM writes, synchronous and async signals are indexed without raw payloads',()=>{
  const src=fixture({
    'Worker.java':'class Worker { Remote remote; @XxlJob("nightly") public void refresh() { remote.push(); }}',
    'Remote.java':'@FeignClient("nodes") interface Remote { void push(); }',
    'RemoteImpl.java':'class RemoteImpl implements Remote { ItemMapper db; IMqttClient client; ExecutorService pool; public void push(){ db.fetch(); pool.submit(() -> db.insert(null)); client.publish("devices/all", "top-secret-body"); } }',
    'ItemMapper.java':'@Mapper interface ItemMapper extends BaseMapper<ItemDO> { void fetch(); void other(); }',
    'ItemDO.java':'@TableName("items") class ItemDO {}',
    'Endpoint.java':'@RestController class Endpoint { Remote r; void submit(){r.push();} }'
  },{
    dbEntities:[{file:'ItemDO.java',table:'items'}],
    mybatisXmlLinks:[{file:'Item.xml',mapperFile:'ItemMapper.java',statements:[{id:'fetch',kind:'select',startLine:5,endLine:7,tables:['inv']},{id:'other',kind:'select',startLine:9,endLine:10,tables:['unexpected']}]}]
  });
  const graph=src.javaGraph, signals=graph.nodes.flatMap(n=>n.signals);
  assert.equal(signals.some(s=>s.kind==='JOB'&&s.value==='nightly'),true);
  assert.equal(signals.some(s=>s.kind==='MQTT'&&s.operation==='publish'),true);
  assert.equal(signals.some(s=>s.kind==='ASYNC'),true);
  assert.equal(signals.some(s=>s.kind==='DB'&&s.table==='items'&&s.operation==='insert'),true);
  assert.equal(JSON.stringify(src.javaFileInfos['RemoteImpl.java'].methodUnit).includes('top-secret-body'),false);
  const result=createJavaChainResolver(graph)('Endpoint.java','submit');
  assert.deepEqual(result.tables,['inv','items']);
  assert.deepEqual(result.xmlFiles,['Item.xml']);
  assert.equal(result.crossServiceTargets.includes('RemoteImpl.java'),true);
  const idx=hydrateGraphImpactIndex(JSON.parse(serializeGraphImpactIndex(buildGraphImpactIndex(src))));
  assert.equal(idx.javaEntries['Worker.java#refresh'][0].kind,'JOB');
  assert.equal(idx.symbolCallers['RemoteImpl.java#push'].includes('Remote.java#push'),true);
  assert.equal(idx.symbolCallers['Remote.java#push'].includes('Worker.java#refresh'),true);
});
test('RocketMQ transaction and static topic imports reach the consumer with explicit topic evidence',()=>{
  const src=fixture({
    'Out.java':'import static lib.Topics.SETTLE;\nclass Out { RocketMQTemplate queue; void run(){queue.sendMessageInTransaction(SETTLE, o, arg);} }',
    'In.java':'import lib.Topics;\n@RocketMQMessageListener(topic=Topics.SETTLE,consumerGroup="group") class In { void onMessage(Notice notice) { SseServer.sendMessage("refresh", 1); } }',
    'Else.java':'import other.Topics;\n@RocketMQMessageListener(topic=Topics.SETTLE) class Else {void onMessage(Notice notice){}}'
  });
  assert.deepEqual(src.javaGraph.edges.filter(e=>e.kind==='ROCKETMQ').map(e=>e.toId),['In.java#onMessage']);
  assert.equal(src.javaGraph.nodes.flatMap(n=>n.signals).some(s=>s.kind==='SSE'),true);
});
test('ambiguous overload has a gap, malformed class cannot grant narrowing',()=>{
  const src=fixture({'C.java':'class C { void a(){b(x);} void b(String x){} void b(Number n){} }','Broken.java':'class Broken { void m( {'});
  assert.deepEqual(src.javaGraph.partialFiles,['Broken.java','C.java']);
  const idx=buildGraphImpactIndex(src,{meta:{coverage:{clean:true}}});
  assert.equal(evaluateGraphAssistedImpact({graphIndex:idx,changedFiles:['C.java'],diffHunks:{'C.java':[{startLine:1,endLine:1}]}}).eligible,false);
});

test('explicit endpoint aliases share evidence, independent paths and background triggers require full testing',()=>{
  const endpoint={file:'C.java',handler:'send',method:'POST',path:'/prefix/items',aliasedPaths:['/items']};
  const sample=fixture({'C.java':'class C { void send(){ } }'}, {backendEndpoints:[endpoint]});
  const cm={apis:{'POST /prefix/items':{path:'/prefix/items',coveringSpecs:['send.spec.ts']}}};
  const impact=idx=>evaluateGraphAssistedImpact({graphIndex:idx,changedFiles:['C.java'],diffHunks:{'C.java':[{startLine:1,endLine:1}]}});
  const index=buildGraphImpactIndex(sample,{meta:{coverage:{clean:true}}},cm);
  assert.equal(impact(index).eligible,true);
  index.javaEntries={'C.java#send':[{kind:'JOB'}]};
  assert.equal(impact(index).eligible,false);
  sample.backendEndpoints.push({...endpoint,path:'/other',aliasedPaths:[]});
  assert.equal(impact(buildGraphImpactIndex(sample,{meta:{coverage:{clean:true}}},cm)).eligible,false);
  const long=buildGraphImpactIndex(sample,{meta:{coverage:{clean:true}}},cm);
  for(let i=0;i<12;i++)long.symbolCallers[i===0?'C.java#send':'C.java#m'+i]=['C.java#m'+(i+1)];
  long.controllerEndpoints['C.java#send']=long.controllerEndpoints['C.java#send'].slice(0,1);
  assert.match(impact(long).reason,/caller-traversal-limit/);
});
test('overloads resolve using declared argument types and MQTT topic format is never evaluated',()=>{
  const src=fixture({
    'Api.java':'class Api { Service s; void save(Input body){ s.run(body); } }',
    'Service.java':'interface Service {\n void run(Input body);\n void run(Other request);\n}',
    'ServiceImpl.java':'class ServiceImpl implements Service {\n void run(Input in){ }\n void run(Other other){ }\n}',
    'EventBus.java':'class EventBus { static final String MQTT_TOPIC_PATTERN="org%s/%s"; IMqttClient mqtt; String topic(){return String.format(MQTT_TOPIC_PATTERN,x,y);} void publish(){msg.setQos(1);mqtt.publish(topic(),msg);} }'
  });
  assert.deepEqual(src.javaGraph.edges.filter(e=>e.fromId==='Api.java#save').map(e=>e.toId),['Service.java#run@2']);
  const signals=src.javaGraph.nodes.flatMap(n=>n.signals);
  assert.equal(signals.some(s=>s.kind==='MQTT'&&s.operation==='topicPattern'&&s.value==='org%s/%s'),true);
  assert.equal(signals.some(s=>s.kind==='MQTT'&&s.operation==='setQos'&&s.value==='1'),true);
});
test('local generic declaration disambiguates a same-arity overload and survives scope exit',()=>{
  const src=fixture({'Actions.java':[
    'class Actions {',
    ' void next(List<String> values) {}',
    ' void next(String value) {}',
    ' void route() { Set<String> labels = getLabels(); { List<String> inputs = toInputs(labels); next(inputs); } String inputs = "reset"; next(inputs); }',
    '}'
  ].join('\n')});
  assert.deepEqual(src.javaGraph.edges.map(e=>[e.toId,e.evidence]),[['Actions.java#next@2','B'],['Actions.java#next@3','B']]);
});
test('inherited MyBatis Plus batch writes require a concrete service type and bound mapper',()=>{
  const sample=fixture({
    'CatalogMapper.java':'interface CatalogMapper extends BaseMapper<Product> {}',
    'Product.java':'class Product {}',
    'CatalogWriter.java':'import com.baomidou.mybatisplus.extension.service.impl.ServiceImpl;\nclass CatalogWriter extends ServiceImpl<CatalogMapper, Product> { void commit(){super.saveBatch(batch);} }',
    'Unrelated.java':'import third.party.ServiceImpl;\nclass Unrelated extends ServiceImpl<CatalogMapper, Product> { void commit(){super.saveBatch(batch);} }'
  }, {dbEntities:[{file:'Product.java',table:'catalog_product'}]});
  const writer=sample.javaGraph.nodes.find(n=>n.className==='CatalogWriter');
  assert.ok(writer.signals.some(s=>s.kind==='DB'&&s.operation==='insert'&&s.table==='catalog_product'&&s.line===2&&s.evidence==='C'));
  assert.equal(sample.javaGraph.nodes.find(n=>n.className==='Unrelated').signals.length,0);
});

test('annotated mapper SQL preserves direct tables, separates handlers and flags providers without storing payloads', ()=>{
  const {javaGraph:g}=fixture({
    'Endpoint.java':'@RestController class Endpoint { ItemMapper db; public void list(){db.fetch();} public void archive(){db.archive();} public void dynamic(){db.dynamic();} }',
    'ItemMapper.java':[
      '@Mapper interface ItemMapper extends BaseMapper<ItemDO> {',
      ' @Select("SELECT id FROM items WHERE data = \'FROM sensitive_sample\'")',
      ' String fetch();',
      ' @org.apache.ibatis.annotations.Update({"UPDATE archived_items", "SET removed = 1"})',
      ' void archive();',
      ' @SelectProvider(type = Statements.class, method = "load") String dynamic();',
      '}'
    ].join('\n'),
    'ItemDO.java':'@TableName("items") class ItemDO {}'
  },{dbEntities:[{file:'ItemDO.java',table:'items'}]});
  const resolve=createJavaChainResolver(g);
  assert.deepEqual(resolve('Endpoint.java','list').tables,['items']);
  assert.deepEqual(resolve('Endpoint.java','archive').tables,['archived_items']);
  assert.ok(g.nodes.find(n=>n.name==='fetch').signals.some(s=>s.operation==='read'&&s.line===2));
  assert.ok(g.nodes.find(n=>n.name==='archive'&&n.role==='mapper').signals.some(s=>s.operation==='update'&&s.line===4));
  assert.equal(resolve('Endpoint.java','dynamic').partial,true);
  assert.doesNotMatch(JSON.stringify(g),/sensitive_sample|SELECT id FROM|SET removed/i);
});

test('bound mapper fields and getters preserve tables without overriding local bindings or inferring unrelated services',()=>{
  const {javaGraph:g}=fixture({
    'CatalogMapper.java':'interface CatalogMapper extends BaseMapper<Product> { @Select("select id from special_items") int special(); }',
    'Product.java':'class Product {}',
    'Catalog.java':[
      'import com.baomidou.mybatisplus.extension.service.impl.ServiceImpl;',
      'class Catalog extends ServiceImpl<CatalogMapper, Product> {',
      ' void read(){baseMapper.selectList(null);}',
      ' void write(){this.baseMapper.updateById(row);}',
      ' void custom(){this.getBaseMapper().special();}',
      ' void other(){client.getBaseMapper().selectList(null);}',
      ' void shadow(Audit baseMapper){baseMapper.selectList(null);}',
      ' void saveLocal(){saveBatch(rows);}',
      ' void viaService(){this.list();}',
      '}',
    ].join('\n'),
    'Qualified.java':'class Qualified extends com.baomidou.mybatisplus.extension.service.impl.ServiceImpl<CatalogMapper, Product> { void run(){baseMapper.selectById(id);} }',
    'Wildcard.java':'import com.baomidou.mybatisplus.extension.service.impl.*; class Wildcard extends ServiceImpl<CatalogMapper, Product> { void run(){baseMapper.selectList(null);} }',
    'Foreign.java':'import other.lib.ServiceImpl; class Foreign extends ServiceImpl<CatalogMapper, Product> { void read(){baseMapper.selectList(null);} }',
    'Broken.java':'import com.baomidou.mybatisplus.extension.service.impl.ServiceImpl; class Broken extends ServiceImpl<MissingMapper, Product> { void read(){baseMapper.selectList(null);} }',
    'WithOverride.java':'import com.baomidou.mybatisplus.extension.service.impl.ServiceImpl; class WithOverride extends ServiceImpl<CatalogMapper, Product> { void list(){} void call(){this.list();} }',
    'Endpoint.java':'@RestController class Endpoint { Catalog service; void items(){service.read();} }',
  },{dbEntities:[{file:'Product.java',table:'products'}]});
  const resolve=createJavaChainResolver(g);
  assert.deepEqual(resolve('Endpoint.java','items').tables,['products']);
  for(const name of ['read','write','saveLocal','viaService'])assert.deepEqual(resolve('Catalog.java',name).tables,['products'],name);
  assert.deepEqual(resolve('Catalog.java','custom').tables,['special_items']);
  for(const name of ['other','shadow'])assert.deepEqual(resolve('Catalog.java',name).tables,[]);
  for(const name of ['Qualified.java','Wildcard.java'])assert.deepEqual(resolve(name,'run').tables,['products']);
  assert.deepEqual(resolve('Foreign.java','read').tables,[]);
  assert.deepEqual(resolve('WithOverride.java','call').tables,[]);
  assert.equal(resolve('Broken.java','read').partial,true);
});

test('inherited CRUD through injected receivers uses a unique binding and respects overrides',()=>{
  const dbEntities=[{file:'Product.java',table:'catalog_product'}];
  const units={
    'Product.java':'package demo; class Product {}',
    'CatalogMapper.java':'package demo; interface CatalogMapper extends BaseMapper<Product> {}',
    'CatalogService.java':'package demo; import com.baomidou.mybatisplus.extension.service.impl.ServiceImpl; class CatalogService extends ServiceImpl<CatalogMapper, Product> implements CatalogApi {}',
    'CatalogApi.java':'package demo; interface CatalogApi extends IService<Product> {}',
    'Owner.java':'package demo; import com.baomidou.mybatisplus.extension.service.impl.ServiceImpl; class Owner extends ServiceImpl<CatalogMapper, Product>{ public void list(){} }',
    'Endpoint.java':[
     'package demo;',
     '@RestController class Endpoint {',
     ' CatalogService catalog; CatalogApi api; Owner owner;',
     ' void lookup(){catalog.list();}',
     ' void write(){catalog.updateById(row);}',
     ' void byApi(){api.getById(id);}',
     ' void override(){owner.list();}',
     '}'
    ].join('\n')
  };
  const g=fixture(units,{dbEntities}).javaGraph;
  const resolve=createJavaChainResolver(g);
  for(const name of ['lookup','write','byApi']){
    const chain=resolve('Endpoint.java',name);
    assert.deepEqual(chain.tables,['catalog_product'],name);
    assert.ok(chain.services.includes('CatalogService.java'));
    assert.equal(chain.evidence,'C');
  }
  assert.equal(g.nodes.find(n=>n.name==='write').signals[0].operation,'update');
  assert.deepEqual(resolve('Endpoint.java','override').tables,[]);
  const multiple=fixture({...units,'Other.java':'package demo; class Other implements CatalogApi {}'},{dbEntities});
  const ambiguous=createJavaChainResolver(multiple.javaGraph)('Endpoint.java','byApi');
  assert.ok(ambiguous.partial);
  assert.deepEqual(ambiguous.tables,[]);
});

test('interface dispatch reaches inherited implementations and keeps missing implementations partial',()=>{
 const src=fixture({
  'Web.java':'@RestController class Web { CatalogService api; OtherService other; void read(){api.fetch();} void notBound(){other.fetch();} }',
  'CatalogService.java':'interface CatalogService { void fetch(); }',
  'OtherService.java':'interface OtherService { void fetch(); }',
  'CatalogServiceImpl.java':'class CatalogServiceImpl extends BaseService implements CatalogService {}',
  'BaseService.java':'class BaseService { ProductMapper db; public void fetch(){db.selectList(null);} }',
  'Product.java':'class Product {}',
  'ProductMapper.java':'interface ProductMapper extends BaseMapper<Product> {}'
 },{dbEntities:[{file:'Product.java',table:'catalog_product'}]});
 const resolve=createJavaChainResolver(src.javaGraph);
 const read=resolve('Web.java','read');
 assert.deepEqual(read.tables,['catalog_product']);
 assert.ok(read.services.includes('BaseService.java'));
 assert.equal(read.partial,false);
 assert.equal(resolve('Web.java','notBound').partial,true);
 const edge=src.javaGraph.edges.filter(e=>e.fromId==='CatalogService.java#fetch');
 assert.deepEqual(edge.map(e=>e.toId),['BaseService.java#fetch']);
 const index=buildGraphImpactIndex(src);
 assert.ok(index.symbolCallers['BaseService.java#fetch'].includes('CatalogService.java#fetch'));
});
test('a local override takes precedence, a default has a body and ambiguous dispatch remains partial',()=>{
 const files={
  'Controller.java':'@RestController class Controller { CatalogService api; void read(){api.fetch();} void status(){api.status();} }',
  'Parent.java':'interface Parent { void fetch(); }',
  'CatalogService.java':'interface CatalogService extends Parent { default void status(){} }',
  'CatalogServiceImpl.java':'class CatalogServiceImpl extends BaseService implements CatalogService { public void fetch(){} }',
  'BaseService.java':'class BaseService { ProductMapper db; public void fetch(){db.selectList(null);} }',
  'Product.java':'class Product {}',
  'ProductMapper.java':'interface ProductMapper extends BaseMapper<Product> {}'
 };
 const graph=()=>fixture(files,{dbEntities:[{file:'Product.java',table:'catalog_product'}]}).javaGraph;
 const start=graph();
 assert.deepEqual(createJavaChainResolver(start)('Controller.java','read').tables,[]);
 assert.equal(createJavaChainResolver(start)('Controller.java','status').partial,false);
 files['Alternative.java']='class Alternative extends BaseService implements CatalogService {}';
 const second=graph();
 assert.equal(createJavaChainResolver(second)('Controller.java','read').partial,true);
});
