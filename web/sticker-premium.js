/* ==========================================================================
   旅行绘本 · 游戏级贴纸交互特效
   原神品质：拖拽轨迹粒子、弹性碰撞、爆发动画
   ========================================================================== */
(function(global) {
  'use strict';

  const StickerFX = {
    // 拖拽轨迹系统
    trailCanvas: null,
    lastTrailTime: 0,
    trailInterval: 16, // 60fps

    // 初始化
    init() {
      // 创建轨迹画布容器
      if (!this.trailCanvas) {
        this.trailCanvas = document.createElement('div');
        this.trailCanvas.id = 'drag-trail-canvas';
        document.body.appendChild(this.trailCanvas);
      }
      
      // 监听拖拽事件（通过 MutationObserver 或手动调用）
      this.hookDragEvents();
    },

    // 监听拖拽开始
    onDragStart(element) {
      if (!element) return;
      // .sticker-dragging 会把元素改成 position:fixed 且 pointer-events:none，
      // 但没给 left/top：fixed 元素失去静态流位置后会落到视口左上角而不是手指下，
      // pointer-events:none 还会打断在飞的 pointer capture。改为只跟随指针平移，
      // 不脱离文档流、不吞事件。
      const r = element.getBoundingClientRect();
      this._dragOffsetX = 0;
      this._dragOffsetY = 0;
      element.classList.add('sticker-dragging');
      element.style.left = r.left + 'px';
      element.style.top = r.top + 'px';
      element.style.width = r.width + 'px';
      element.style.height = r.height + 'px';
      this.lastTrailTime = 0;
    },

    // 拖拽移动（生成轨迹粒子 + 贴纸跟随指针）
    onDragMove(x, y) {
      const now = Date.now();
      if (now - this.lastTrailTime < this.trailInterval) return;
      this.lastTrailTime = now;

      // 贴纸本体跟随指针：position:fixed 已由 onDragStart 设好 left/top
      const el = document.querySelector('.sticker-dragging');
      if (el) { el.style.left = x + 'px'; el.style.top = y + 'px'; }

      // 创建轨迹粒子
      const particle = document.createElement('div');
      particle.className = 'trail-particle';
      particle.style.left = x + 'px';
      particle.style.top = y + 'px';
      
      // 随机偏移
      const offsetX = (Math.random() - 0.5) * 20;
      const offsetY = (Math.random() - 0.5) * 20;
      particle.style.transform = `translate(${offsetX}px, ${offsetY}px)`;
      
      this.trailCanvas.appendChild(particle);
      
      // 动画结束后移除
      setTimeout(() => {
        if (particle.parentNode) {
          particle.parentNode.removeChild(particle);
        }
      }, 600);
    },

    // 拖拽结束
    onDragEnd(element, placed = false) {
      if (!element) return;
      element.classList.remove('sticker-dragging');
      // 清掉 onDragStart 写进去的定位，交回业务层（Book.startDrag）自己摆位
      element.style.removeProperty('left');
      element.style.removeProperty('top');
      element.style.removeProperty('width');
      element.style.removeProperty('height');

      if (placed) {
        // 贴纸成功放置 - 爆发动画
        this.burstEffect(element);
        this.rippleEffect(element);
      }
    },

    // 爆发粒子效果
    burstEffect(element) {
      if (!element) return;
      
      const rect = element.getBoundingClientRect();
      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;
      
      const burstContainer = document.createElement('div');
      burstContainer.className = 'sticker-burst';
      burstContainer.style.position = 'fixed';
      burstContainer.style.left = centerX + 'px';
      burstContainer.style.top = centerY + 'px';
      burstContainer.style.pointerEvents = 'none';
      burstContainer.style.zIndex = '9999';
      
      // 创建12个爆发粒子
      for (let i = 0; i < 12; i++) {
        const particle = document.createElement('div');
        particle.className = 'burst-particle';
        
        const angle = (i / 12) * Math.PI * 2;
        const distance = 60 + Math.random() * 40;
        const x = Math.cos(angle) * distance;
        const y = Math.sin(angle) * distance;
        
        particle.style.setProperty('--burst-x', x + 'px');
        particle.style.setProperty('--burst-y', y + 'px');
        
        // 随机延迟
        particle.style.animationDelay = (i * 20) + 'ms';
        
        burstContainer.appendChild(particle);
      }
      
      document.body.appendChild(burstContainer);
      
      setTimeout(() => {
        if (burstContainer.parentNode) {
          burstContainer.parentNode.removeChild(burstContainer);
        }
      }, 1000);
    },

    // 涟漪效果
    rippleEffect(element) {
      if (!element) return;
      
      const rect = element.getBoundingClientRect();
      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;
      
      const ripple = document.createElement('div');
      ripple.className = 'sticker-ripple';
      ripple.style.position = 'fixed';
      ripple.style.left = centerX + 'px';
      ripple.style.top = centerY + 'px';
      ripple.style.transform = 'translate(-50%, -50%)';
      ripple.style.zIndex = '9998';
      
      document.body.appendChild(ripple);
      
      setTimeout(() => {
        if (ripple.parentNode) {
          ripple.parentNode.removeChild(ripple);
        }
      }, 800);
    },

    // 碰撞反馈（边界检测）
    bounceEffect(element) {
      if (!element) return;
      element.classList.add('sticker-bounce');
      setTimeout(() => {
        element.classList.remove('sticker-bounce');
      }, 300);
    },

    // Pop-in 入场动画
    popIn(element) {
      if (!element) return;
      element.classList.add('sticker-pop-in');
      
      // 同时触发爆发效果
      setTimeout(() => {
        this.burstEffect(element);
      }, 100);
      
      setTimeout(() => {
        element.classList.remove('sticker-pop-in');
      }, 500);
    },

    // Hook 到现有的拖拽系统
    hookDragEvents() {
      // 监听 pointer 事件来触发特效
      let dragTarget = null;
      let isDragging = false;
      let startX = 0, startY = 0;

      document.addEventListener('pointerdown', (e) => {
        const target = e.target.closest('.sticker-card, .pattern-card');
        if (target && target.hasAttribute('onpointerdown')) {
          dragTarget = target;
          startX = e.clientX; startY = e.clientY;
          isDragging = false; // 先当作点击，移动超过阈值才算拖拽
          this.onDragStart(target);
        }
      }, { capture: true });

      document.addEventListener('pointermove', (e) => {
        if (dragTarget && isDragging) {
          this.onDragMove(e.clientX, e.clientY);
        }
        // 延迟判断是否真正开始拖拽：必须有实际位移。
        // 老写法是「pointerdown 后任意一次 pointermove 就算拖拽」，于是每次轻点
        // 托盘贴纸都会触发 pointerup → burstEffect + rippleEffect（#3 BUG）
        if (dragTarget && !isDragging &&
            (Math.abs(e.clientX - startX) > 6 || Math.abs(e.clientY - startY) > 6)) {
          isDragging = true;
        }
      }, { passive: true });

      document.addEventListener('pointerup', () => {
        if (dragTarget) {
          // 只有真的拖过才算「放置成功」，轻点不喷粒子
          this.onDragEnd(dragTarget, isDragging);
          dragTarget = null;
          isDragging = false;
        }
      });

      document.addEventListener('pointercancel', () => {
        if (dragTarget) {
          this.onDragEnd(dragTarget, false);
          dragTarget = null;
          isDragging = false;
        }
      });
    },

    // 清理轨迹画布
    clearTrails() {
      if (this.trailCanvas) {
        this.trailCanvas.innerHTML = '';
      }
    }
  };

  // 自动初始化
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => StickerFX.init());
  } else {
    StickerFX.init();
  }

  // 暴露到全局
  global.StickerFX = StickerFX;

})(window);

/* ==========================================================================
   增强现有 Book 对象的贴纸方法
   ========================================================================== */
(function() {
  'use strict';

  // 等待 Book 对象加载
  const enhanceBook = () => {
    if (typeof Book === 'undefined') {
      setTimeout(enhanceBook, 100);
      return;
    }

    // 保存原始方法
    const originalTrayDown = Book.trayDown;
    const originalStartDrag = Book.startDrag;

    // 增强 trayDown（托盘拖拽开始）
    if (originalTrayDown) {
      Book.trayDown = function(id, event) {
        const result = originalTrayDown.call(this, id, event);
        
        // 触发拖拽开始特效
        if (event && event.target) {
          const card = event.target.closest('.sticker-card, .pattern-card');
          if (card && window.StickerFX) {
            window.StickerFX.onDragStart(card);
          }
        }
        
        return result;
      };
    }

    // 增强 startDrag
    if (originalStartDrag) {
      Book.startDrag = function(id, event, builtin) {
        const result = originalStartDrag.call(this, id, event, builtin);
        
        if (event && event.target) {
          const card = event.target.closest('.sticker-card, .pattern-card');
          if (card && window.StickerFX) {
            window.StickerFX.onDragStart(card);
          }
        }
        
        return result;
      };
    }

    console.log('🎮 贴纸游戏级特效已启用');
  };

  enhanceBook();
})();
