/* Kitten4 预编译核心（从 kitten-runner/k4/compile.js 抽取，去掉 XHR 拦截与 optifun 优化）
   作用：把编辑器工作区里的 block_data_json 编译成播放器认识的 compile_result。 */
(function () {
  'use strict';
  if (window.__k4pCompileCore) return;
  window.__k4pCompileCore = true;

  function containerReady() {
    return !!(window.__k4c && window.__k4b && window.__k4b.JSONEntityCompiler);
  }

  function compileEntity(comp, util, id, bdj, sceneId) {
    var r;
    try {
      r = comp.compile({ id: id, blocksJSON: bdj });
    } catch (e) {
      return null;
    }
    var clean = util.misc.ce_without_cyclical_references(r);

    var fixNum = function (b) {
      var p = b && b.params;
      if (p && typeof p.NUM === 'number') p.NUM = String(p.NUM);
    };
    for (var k in clean.compiled_block_map) util.block.ast_for_each(clean.compiled_block_map[k], fixNum);
    for (var k2 in clean.procedures) util.block.ast_for_each(clean.procedures[k2], fixNum);

    var rg = {};
    if (sceneId) {
      for (var bid in clean.compiled_block_map) {
        var t = clean.compiled_block_map[bid].type;
        if (t !== 'start_on_click' && t !== 'start_as_a_mirror') rg[bid] = sceneId;
      }
    }
    clean.running_group_id = rg;
    return clean;
  }

  window.__k4pCompileProject = function (json) {
    if (!containerReady()) return null;
    var c = window.__k4c;
    var B = window.__k4b;
    var comp = c.get(B.JSONEntityCompiler);
    var util = c.get(B.Util);
    if (!comp || !util || !util.misc) return null;

    var theatre = (json && json.theatre) || {};
    var scenes = theatre.scenes || {};
    var actors = theatre.actors || {};
    var out = [];

    for (var sid in scenes) {
      var s = scenes[sid] || {};
      var sb = s.block_data_json;
      if (sb && sb.blocks) {
        var r1 = compileEntity(comp, util, sid, sb, null);
        if (!r1) return null;
        out.push(r1);
      } else {
        out.push({ id: sid, procedures: {}, compiled_block_map: {}, running_group_id: {} });
      }
    }

    for (var aid in actors) {
      var a = actors[aid] || {};
      var ab = a.block_data_json;
      if (ab && ab.blocks) {
        var r2 = compileEntity(comp, util, aid, ab, a.scene || null);
        if (!r2) return null;
        out.push(r2);
      } else {
        out.push({ id: aid, procedures: {}, compiled_block_map: {}, running_group_id: {} });
      }
    }
    return out;
  };
})();