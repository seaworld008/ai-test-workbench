// @ts-check
import {stripVTControlCharacters} from '../core/outcome.mjs';
import {redactSecrets} from '../core/redact.mjs';
import {localFinding} from './flow-search.mjs';

/** A terminal query should not echo untrusted payloads or entire method graphs.
 * @param {any} out @param {string} lang
 */
export function formatMapBrief(out,lang) {
  const zh=lang==='zh';
  /** @param {string} a @param {string} b */
  const t=(a,b)=>zh?a:b;
  /** @param {string} v */
  const safe=v=>redactSecrets(stripVTControlCharacters(String(v)).replace(/[\r\n\t]/g,' ')).slice(0,300);
  const s=out.flowSummary;
  const ge=out.graphEngine;
  const engine=ge?.degradedReason==='builtin-engine-requested'?t('内置引擎','built-in engine')
    :ge?.mode==='enriched'?safe(ge.provider):t('内置引擎（回退）','built-in fallback');
  const lines=[
    '[CodeMap v5] '+(out.unchanged?t('复用地图','Using cached map'):t('已生成地图','Map generated'))+' #'+out.revision+' · '+engine,
    '  '+t('后端端点','Backend endpoints')+' '+s.endpoints+' · '+t('规范 API','Normalized APIs')+' '+out.apisCount+
      ' · '+t('功能','Features')+' '+out.featureMapSummary?.features+' · '+t('调用链','Chains')+' '+out.serviceChainsCount+' · '+t('数据实体','Entities')+' '+s.entities,
    '  '+t('关联用例的路由','Routes linked to specs')+' '+out.coverage.coveredRoutes+'/'+out.coverage.totalRoutes+
      ' · '+t('业务用例实际执行','Business tests executed')+' '+s.businessExecuted+' · '+t('待复核线索','Review candidates')+' '+s.findings+' · '+t('已记录的开放缺陷','Recorded open defects')+' '+out.openDefects,
  ];
  if(out.projectViewerPath)lines.push('  '+t('打开交互地图','Open project viewer')+'  '+safe(out.projectViewerPath));
  if(ge?.degradedReason&&ge.degradedReason!=='builtin-engine-requested'){
    lines.push('  '+t('回退原因','Fallback reason')+'  '+safe(ge.degradedReason));
  }
  if(s.partialFiles||out.truncated)lines.push('  '+t('部分解析的 Java 文件','Partially resolved Java files')+' '+s.partialFiles+
    (out.truncated?t(' · 扫描已截断',' · Scan truncated'):''));
  const q=out.flowQuery;
  if(q){
    if(q.status==='unmatched'){
      lines.push('  '+t('未找到匹配项。请尝试 类名#方法名、接口路径、表名或消息类型。','No matches. Try Class#method, API path, table or signal kind.'));
    }else{
      lines.push('  '+t('直接匹配方法','Seed methods')+' '+q.seedCount+' · '+t('含上下游方法','Methods incl. neighbors')+' '+q.methods.length+
        ' · '+t('关联端点','Linked endpoints')+' '+q.endpoints.length+' · SQL '+q.statements.length+
        (q.signal?' · '+q.signal+' '+q.signalCount:''));
      for(const n of q.methods.slice(0,Math.min(5,q.seedCount)))lines.push('    '+safe(n.id)+' L'+n.startLine);
      for(const f of q.findings.slice(0,3)){
        const finding=localFinding(f,lang);
        lines.push('    ['+safe(f.rule)+'] '+safe(finding.title||f.reason)+' · '+safe(f.file)+' L'+f.line);
      }
      if(q.displayTruncated)lines.push('  '+t('结果已截断，请缩小查询范围。','Results truncated. Narrow the query.'));
    }
  }
  for(const [key,label,en] of [
    ['systemMapMdPath','代码地图','System map'], ['featureMapMdPath','功能地图','Feature map'],
    ['dataFlowMdPath','数据流','Data flow'], ['dataAtlasMdPath','数据实体','Data atlas'],
    ['onboardingMdPath','使用指南','Onboarding'],
  ])if(out[key])lines.push('  '+t(label,en)+'  '+safe(out[key]));
  return lines.join('\n');
}
