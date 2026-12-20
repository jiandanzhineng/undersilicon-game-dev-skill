(function (root) {
  'use strict';
  if (!root.GameI18n || typeof root.GameI18n.register !== 'function') return;
  root.GameI18n.register({
    en: {
      '准备就绪': 'Ready',
      '运行中': 'Active',
      '超限预警': 'Warning',
      '惩罚输出中': 'Punishing',
      '冷却恢复中': 'Cooldown',
      '已暂停': 'Paused',
      '已结束': 'Ended',
      '暂停': 'Pause',
      '继续': 'Resume',
      '等待连接宿主运行时…': 'Waiting for HostRuntime…',
      '读数超限，{n} 秒后触发惩罚': 'Threshold exceeded, punishing in {n}s',
      '冷却恢复中（剩余 {n} 秒）': 'Cooldown ({n}s left)'
    }
  });
})(typeof window !== 'undefined' ? window : this);
