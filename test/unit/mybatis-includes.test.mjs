import assert from 'node:assert/strict';
import test from 'node:test';
import {extractMybatisXmlDetails,buildMybatisXmlLinks} from '../../src/codemap/rpc-mybatis-extractor.mjs';
import {buildJavaGraph,createJavaChainResolver,extractJavaUnit} from '../../src/codemap/java-graph.mjs';
import {extractJavaMetadata,stripJavaComments} from '../../src/codemap/spring-extractor.mjs';
import {buildGraphImpactIndex} from '../../src/impact/graph-index.mjs';
import {mergeLivingCodeMap} from '../../src/codemap/merger.mjs';
import {computeBlastRadius} from '../../src/codemap/blast-radius.mjs';

function xml(namespace,body) {
  return extractMybatisXmlDetails(namespace+'.xml','.xml','<mapper namespace="'+namespace+'">\n'+body+'\n</mapper>').mapper;
}
const local=()=>xml('demo.Items',[
  '<sql id="name">items</sql>',
  '<sql id="query">SELECT id, name FROM <include refid="name" /> WHERE id = #{id}</sql>',
  '<sql id="other">SELECT id FROM unrelated</sql>',
  '<select id="find"><include refid="demo.Items.query"></include></select>',
  '<select id="all"><include refid="demo.Shared.common"/></select>',
  '<select id="broken"><include refid="absent"/></select>',
  '<select id="trap"><include refid="cycle"/></select>',
  '<sql id="cycle"><include refid="cycle"/></sql>',
  '<!-- <select id="ignored">SELECT * FROM ghost</select> -->',
].join('\n'));
function fixture(){
  const files={
    'Items.java':'package demo; @Mapper interface Items { void find(); void all(); void broken(); void trap(); }',
    'Web.java':'package demo; @RestController class Web { Items db; void read(){db.find();} void readAll(){db.all();} void missing(){db.broken();} }',
  };
  const javaFileInfos=Object.fromEntries(Object.entries(files).map(([f,text])=>[f,{...extractJavaMetadata(f,stripJavaComments(text)),methodUnit:extractJavaUnit(f,text)}]));
  const mybatisMappers=[local(),xml('demo.Shared','<sql id="common">SELECT * FROM common_items WHERE note = \'FROM sensitive_literal\'</sql>')];
  const mybatisXmlLinks=buildMybatisXmlLinks(mybatisMappers,javaFileInfos);
  const src={javaFileInfos,mybatisMappers,mybatisXmlLinks,backendEndpoints:[
    {path:'/read',file:'Web.java',method:'GET',handler:'read'},
    {path:'/all',file:'Web.java',method:'GET',handler:'readAll'},
  ]};
  src.javaGraph=buildJavaGraph(src);
  return src;
}
test('include expansion follows local, nested and cross-namespace fragments with no unrelated tables or raw SQL',()=>{
 const statements=local().statements;
 assert.deepEqual(statements.map(x=>x.id),['find','all','broken','trap']);
 assert.deepEqual(statements[0].tables,['items']);
 assert.deepEqual(statements[0].columns.selected,['id','name']);
 const src=fixture();
 const resolve=createJavaChainResolver(src.javaGraph);
 assert.deepEqual(resolve('Web.java','read').tables,['items']);
 assert.deepEqual(resolve('Web.java','readAll').tables,['common_items']);
 const s=src.mybatisXmlLinks[0].statements;
 assert.deepEqual(s[0].includes.map(i=>i.id),['query','name']);
 assert.equal(s[1].includes[0].file,'demo.Shared.xml');
 assert.doesNotMatch(JSON.stringify(src.mybatisXmlLinks),/sensitive_literal|SELECT id|ghost/);
 assert.equal(resolve('Web.java','missing').partial,true);
 assert.equal(resolve('Items.java','trap').partial,true);
});
test('editing a shared fragment reaches the bound statement, and table blast reaches its HTTP caller',()=>{
 const src=fixture();
 const graph=buildGraphImpactIndex(src);
 assert.ok(graph.symbolCallers['demo.Shared.xml#common'].includes('demo.Items.xml#all'));
 const codeMap=mergeLivingCodeMap(null,{sourceIndex:src});
 assert.deepEqual(codeMap.apis['GET /read'].linkedDbTables,['items']);
 const result=computeBlastRadius('items',{codeMap,graphIndex:graph});
 assert.ok(result.affected.apis.includes('GET /read'));
 assert.ok(!result.affected.apis.includes('GET /all'));
 assert.equal(result.recommendedMode,'full');
 assert.ok(result.ambiguities.includes('items'));
 assert.ok(computeBlastRadius('Items.java',{codeMap,graphIndex:graph}).affected.apis.includes('GET /all'));
});
test('duplicate, dynamic and excessive references stay partial without expansion of data values',()=>{
 const x=xml('demo.A',['<sql id="a">SELECT * FROM table_x</sql>','<sql id="a">SELECT * FROM table_y</sql>',
 '<select id="duplicate"><include refid="a"/></select>','<select id="dynamic"><include refid="$'+'{choice}"/></select>',
 '<select id="deep"><include refid="q0"/></select>',...Array.from({length:25},(_,i)=>'<sql id="q'+i+'"><include refid="q'+(i+1)+'"/></sql>')].join('\n'));
 assert.ok(x.statements.every(s=>s.partial===true));
 assert.ok(x.statements.every(s=>s.tables.length===0));
});
