(function () {
  "use strict";

  const STORAGE_KEYS = {
    COMPLETED: "en30_completed_v1",
    FAVORITES: "en30_favorites_v1",
    QUIZ: "en30_quiz_v1"
  };

  function safeGet(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function safeSet(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (_) {}
  }

  function getCompleted() {
    return safeGet(STORAGE_KEYS.COMPLETED, {});
  }

  function isDayCompleted(day) {
    const map = getCompleted();
    return Boolean(map[String(day)]);
  }

  function toggleDayCompleted(day) {
    const map = getCompleted();
    const k = String(day);
    if (map[k]) {
      delete map[k];
    } else {
      map[k] = { ts: Date.now() };
    }
    safeSet(STORAGE_KEYS.COMPLETED, map);
    return Boolean(map[k]);
  }

  function getFavorites() {
    return safeGet(STORAGE_KEYS.FAVORITES, []);
  }

  function isFavorite(id) {
    return getFavorites().some((item) => item.id === id);
  }

  function toggleFavorite(item) {
    const list = getFavorites();
    const idx = list.findIndex((x) => x.id === item.id);
    let saved = false;
    if (idx >= 0) {
      list.splice(idx, 1);
    } else {
      list.unshift(item);
      saved = true;
    }
    safeSet(STORAGE_KEYS.FAVORITES, list);
    return saved;
  }

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return "00:00";
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
  }

  function showToast(msg) {
    let el = document.getElementById("app-toast");
    if (!el) {
      el = document.createElement("div");
      el.id = "app-toast";
      el.style.cssText =
        "position:fixed;bottom:24px;left:50%;transform:translateX(-50%);background:rgba(28,36,32,0.92);color:#fff;padding:10px 16px;border-radius:999px;font-size:13px;font-weight:600;z-index:99;max-width:88vw;text-align:center;transition:opacity .2s;pointer-events:none;";
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.style.opacity = "1";
    clearTimeout(el._timer);
    el._timer = setTimeout(() => {
      el.style.opacity = "0";
    }, 2600);
  }

  function speakFallback(text, rate, onEnd) {
    if (!("speechSynthesis" in window) || !text) {
      showToast("当前环境暂不支持语音兜底，请检查网络连接");
      if (onEnd) onEnd();
      return;
    }
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = "en-US";
      utter.rate = rate || 1.0;
      if (onEnd) {
        utter.onend = onEnd;
        utter.onerror = onEnd;
      }
      window.speechSynthesis.speak(utter);
      showToast("离线兜底：已切换浏览器朗读");
    } catch (_) {
      if (onEnd) onEnd();
    }
  }

  function setPreservesPitch(audioEl) {
    if (!audioEl) return;
    audioEl.preservesPitch = true;
    audioEl.mozPreservesPitch = true;
    audioEl.webkitPreservesPitch = true;
  }

  // Shared single audio player for short clips (phrases, shadowing, QR, accent)
  let sharedAudio = null;
  let activeClipBtn = null;

  function stopSharedAudio() {
    if (sharedAudio) {
      sharedAudio.pause();
      sharedAudio.onended = null;
      sharedAudio.onerror = null;
    }
    if (activeClipBtn) {
      activeClipBtn.textContent = activeClipBtn.dataset.origLabel || "▶ 播放";
      activeClipBtn = null;
    }
    if ("speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch (_) {}
    }
  }

  function playClip(src, fallbackText, btn, options) {
    const opts = options || {};
    const rate = opts.rate || 1.0;
    const onEnded = opts.onEnded || null;

    if (btn && activeClipBtn === btn && sharedAudio && !sharedAudio.paused) {
      stopSharedAudio();
      return;
    }

    stopSharedAudio();

    if (!sharedAudio) {
      sharedAudio = new Audio();
      sharedAudio.preload = "none";
    }
    setPreservesPitch(sharedAudio);

    if (btn) {
      if (!btn.dataset.origLabel) btn.dataset.origLabel = btn.textContent;
      activeClipBtn = btn;
      btn.textContent = "🔊 播放中…";
    }

    const cleanup = () => {
      if (btn) {
        btn.textContent = btn.dataset.origLabel || "▶ 播放";
      }
      if (activeClipBtn === btn) activeClipBtn = null;
      if (onEnded) onEnded();
    };

    sharedAudio.src = src;
    sharedAudio.playbackRate = rate;
    sharedAudio.onended = cleanup;
    sharedAudio.onerror = () => {
      if (btn) btn.textContent = btn.dataset.origLabel || "▶ 播放";
      if (activeClipBtn === btn) activeClipBtn = null;
      speakFallback(fallbackText, rate, onEnded);
    };

    const p = sharedAudio.play();
    if (p && typeof p.catch === "function") {
      p.catch(() => {
        if (btn) btn.textContent = btn.dataset.origLabel || "▶ 播放";
        if (activeClipBtn === btn) activeClipBtn = null;
        speakFallback(fallbackText, rate, onEnded);
      });
    }
  }

  // =========================
  // INDEX PAGE INITIALIZATION
  // =========================
  function initIndexPage() {
    const root = document.getElementById("index-root");
    if (!root) return;

    const basePath = root.dataset.basePath || "";
    const unlockAll = root.dataset.unlockAll === "1";
    const totalDays = Number(root.dataset.totalDays || 30);
    const unlockedCount = Number(root.dataset.unlockedCount || 0);
    const cards = Array.from(document.querySelectorAll(".day-card"));

    function refreshStatsAndCards() {
      const completedMap = getCompleted();
      const favs = getFavorites();
      let doneUnlocked = 0;
      let nextDayNum = null;

      cards.forEach((card) => {
        const d = card.dataset.day;
        const badge = card.querySelector(".js-status-badge");
        const nextBadge = card.querySelector(".js-next-badge");
        if (completedMap[d]) {
          doneUnlocked += 1;
          card.dataset.done = "1";
          card.classList.remove("today-highlight");
          if (nextBadge) nextBadge.classList.add("hidden");
          if (badge) {
            badge.className = "badge badge-done js-status-badge";
            badge.textContent = "✅ 已打卡";
          }
        } else {
          card.dataset.done = "0";
          if (nextDayNum === null) nextDayNum = Number(d);
          if (unlockAll) {
            const isNext = Number(d) === nextDayNum;
            card.classList.toggle("today-highlight", isNext);
            if (nextBadge) nextBadge.classList.toggle("hidden", !isNext);
          }
          if (badge) {
            badge.className = "badge badge-pending js-status-badge";
            badge.textContent = "待训练";
          }
        }
      });

      const heroCta = document.getElementById("hero-cta-btn");
      if (heroCta && unlockAll) {
        if (nextDayNum !== null) {
          const dStr = String(nextDayNum).padStart(2, "0");
          heroCta.href = "days/day-" + dStr + ".html";
          heroCta.textContent = "继续 Day " + dStr + " →";
        } else {
          heroCta.href = "days/day-01.html";
          heroCta.textContent = "已全部完成 ✓";
        }
      }

      const totalDone = Object.keys(completedMap).length;
      const elCompleted = document.getElementById("stat-completed");
      const elUnlocked = document.getElementById("stat-unlocked");
      const elFavs = document.getElementById("stat-favs");
      const elBar = document.getElementById("progress-fill");

      if (elCompleted) elCompleted.textContent = String(totalDone);
      if (elUnlocked) elUnlocked.textContent = unlockedCount + "/" + totalDays;
      if (elFavs) elFavs.textContent = String(favs.length);
      if (elBar) {
        const pct = Math.min(100, Math.round((totalDone / totalDays) * 100));
        elBar.style.width = pct + "%";
      }
    }

    function renderFavoritesPanel() {
      const panel = document.getElementById("favorites-panel");
      const listEl = document.getElementById("favorites-list");
      if (!panel || !listEl) return;

      const favs = getFavorites();
      if (!favs.length) {
        listEl.innerHTML =
          '<div class="card muted-note" style="text-align:center;">还没有收藏任何金句。进入任意一天课程点击“☆ 收藏”即可汇总到这里！</div>';
        return;
      }

      listEl.innerHTML = "";
      favs.forEach((item) => {
        const card = document.createElement("div");
        card.className = "phrase-card";
        const typeLabel = item.type === "business" ? "💼 商用" : "🏠 日用";
        const typeCls = item.type === "business" ? "badge-business" : "badge-daily";
        card.innerHTML = `
          <div class="phrase-top">
            <div class="badges">
              <span class="badge badge-primary">Day ${String(item.day).padStart(2, "0")}</span>
              <span class="badge ${typeCls}">${typeLabel}</span>
            </div>
          </div>
          <div class="phrase-en"></div>
          <div class="phrase-zh"></div>
          <div class="phrase-tip"></div>
          <div class="phrase-actions">
            <button type="button" class="btn btn-soft btn-sm js-fav-play">▶ 播放原声</button>
            <button type="button" class="btn btn-outline btn-sm js-fav-remove">移除收藏</button>
          </div>
        `;
        card.querySelector(".phrase-en").textContent = item.en;
        card.querySelector(".phrase-zh").textContent = item.zh;
        card.querySelector(".phrase-tip").textContent = "💡 " + item.tip;

        const playBtn = card.querySelector(".js-fav-play");
        playBtn.addEventListener("click", () => {
          playClip(basePath + item.audio, item.en, playBtn);
        });

        card.querySelector(".js-fav-remove").addEventListener("click", () => {
          toggleFavorite(item);
          refreshStatsAndCards();
          renderFavoritesPanel();
        });

        listEl.appendChild(card);
      });
    }

    // Filter chips
    const chips = Array.from(document.querySelectorAll(".filter-chip"));
    const listWrap = document.getElementById("days-list");
    const favPanel = document.getElementById("favorites-panel");

    chips.forEach((chip) => {
      chip.addEventListener("click", () => {
        chips.forEach((c) => c.classList.remove("active"));
        chip.classList.add("active");
        const mode = chip.dataset.filter;

        if (mode === "favorites") {
          if (listWrap) listWrap.classList.add("hidden");
          if (favPanel) favPanel.classList.remove("hidden");
          renderFavoritesPanel();
          return;
        }

        if (favPanel) favPanel.classList.add("hidden");
        if (listWrap) listWrap.classList.remove("hidden");

        cards.forEach((card) => {
          const isDone = card.dataset.done === "1";
          const cat = card.dataset.category || "";
          let show = true;
          if (mode === "pending") show = !isDone;
          else if (mode === "done") show = isDone;
          else if (mode === "daily") show = cat.includes("日用");
          else if (mode === "business") show = cat.includes("商用");
          else if (mode && mode.indexOf("week") === 0) show = card.dataset.week === mode.slice(4);
          card.classList.toggle("hidden", !show);
        });
      });
    });

    refreshStatsAndCards();
  }

  // =======================
  // DAY PAGE INITIALIZATION
  // =======================
  function initDayPage() {
    const root = document.getElementById("day-root");
    if (!root) return;

    const currentDay = Number(root.dataset.day);

    // 1. Drawer (往期切换)
    const drawer = document.getElementById("history-drawer");
    const backdrop = document.getElementById("drawer-backdrop");
    const openBtn = document.getElementById("open-drawer-btn");
    const closeBtn = document.getElementById("close-drawer-btn");

    function openDrawer() {
      if (drawer) drawer.classList.add("open");
      if (backdrop) backdrop.classList.add("open");
      updateDrawerBadges();
    }

    function closeDrawer() {
      if (drawer) drawer.classList.remove("open");
      if (backdrop) backdrop.classList.remove("open");
    }

    function updateDrawerBadges() {
      const completed = getCompleted();
      document.querySelectorAll(".drawer-item[data-day]").forEach((el) => {
        const st = el.querySelector(".js-drawer-status");
        if (st) st.textContent = completed[el.dataset.day] ? "✅" : "";
      });
    }

    if (openBtn) openBtn.addEventListener("click", openDrawer);
    if (closeBtn) closeBtn.addEventListener("click", closeDrawer);
    if (backdrop) backdrop.addEventListener("click", closeDrawer);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeDrawer();
    });

    // 2. Module 1: Dialogue Main Audio Player
    const dlgAudio = document.getElementById("dialogue-audio");
    const dlgPlayBtn = document.getElementById("dlg-play-btn");
    const dlgBackBtn = document.getElementById("dlg-back-btn");
    const dlgSeek = document.getElementById("dlg-seek");
    const dlgCur = document.getElementById("dlg-cur");
    const dlgDur = document.getElementById("dlg-dur");
    const speedBtns = Array.from(document.querySelectorAll(".js-dlg-speed"));

    let dlgSpeed = 1.0;
    let turnStopTimer = null;

    if (dlgAudio) {
      setPreservesPitch(dlgAudio);

      const updateDlgBtn = () => {
        if (!dlgPlayBtn) return;
        dlgPlayBtn.textContent = dlgAudio.paused ? "▶ 播放对话" : "⏸ 暂停";
      };

      dlgAudio.addEventListener("loadedmetadata", () => {
        if (dlgDur) dlgDur.textContent = formatTime(dlgAudio.duration);
        if (dlgSeek) dlgSeek.max = String(Math.floor(dlgAudio.duration * 10) || 100);
      });

      dlgAudio.addEventListener("timeupdate", () => {
        if (dlgCur) dlgCur.textContent = formatTime(dlgAudio.currentTime);
        if (dlgSeek && Number.isFinite(dlgAudio.duration) && dlgAudio.duration > 0) {
          dlgSeek.value = String(Math.floor(dlgAudio.currentTime * 10));
        }
      });

      dlgAudio.addEventListener("play", updateDlgBtn);
      dlgAudio.addEventListener("pause", updateDlgBtn);
      dlgAudio.addEventListener("ended", updateDlgBtn);

      if (dlgPlayBtn) {
        dlgPlayBtn.addEventListener("click", () => {
          stopSharedAudio();
          clearTimeout(turnStopTimer);
          if (dlgAudio.paused) {
            dlgAudio.playbackRate = dlgSpeed;
            const p = dlgAudio.play();
            if (p && p.catch) {
              p.catch(() => {
                const fullText = dlgAudio.dataset.fallbackText || "";
                speakFallback(fullText, dlgSpeed);
              });
            }
          } else {
            dlgAudio.pause();
          }
        });
      }

      if (dlgBackBtn) {
        dlgBackBtn.addEventListener("click", () => {
          dlgAudio.currentTime = Math.max(0, dlgAudio.currentTime - 5);
        });
      }

      if (dlgSeek) {
        dlgSeek.addEventListener("input", () => {
          clearTimeout(turnStopTimer);
          dlgAudio.currentTime = Number(dlgSeek.value) / 10;
        });
      }

      speedBtns.forEach((b) => {
        b.addEventListener("click", () => {
          speedBtns.forEach((x) => x.classList.remove("active"));
          b.classList.add("active");
          dlgSpeed = Number(b.dataset.rate || 1.0);
          dlgAudio.playbackRate = dlgSpeed;
        });
      });

      // Individual turn playback from transcript (seeks cleanly inside dialogue.mp3)
      document.querySelectorAll(".js-play-turn").forEach((btn) => {
        btn.addEventListener("click", () => {
          stopSharedAudio();
          clearTimeout(turnStopTimer);
          const start = Number(btn.dataset.start || 0);
          const end = Number(btn.dataset.end || 0);
          const text = btn.dataset.text || "";

          try {
            dlgAudio.currentTime = start;
            dlgAudio.playbackRate = dlgSpeed;
            const p = dlgAudio.play();
            if (p && p.catch) {
              p.catch(() => speakFallback(text, dlgSpeed));
            }
            if (end > start) {
              const ms = ((end - start) / dlgSpeed) * 1000 + 80;
              turnStopTimer = setTimeout(() => {
                dlgAudio.pause();
              }, ms);
            }
          } catch (_) {
            speakFallback(text, dlgSpeed);
          }
        });
      });
    }

    // 3. Transcript toggle
    const transBtn = document.getElementById("toggle-transcript-btn");
    const transBox = document.getElementById("transcript-box");
    if (transBtn && transBox) {
      transBtn.addEventListener("click", () => {
        const hidden = transBox.classList.toggle("hidden");
        transBtn.textContent = hidden
          ? "👁 展开中英双语字幕 & 重点词"
          : "🙈 收起双语字幕";
      });
    }

    // 4. Quiz logic (Module 1 & Module 4)
    const quizState = safeGet(STORAGE_KEYS.QUIZ, {});

    function applyQuizUI(quizEl, chosenIdx) {
      const answerIdx = Number(quizEl.dataset.answer);
      const opts = Array.from(quizEl.querySelectorAll(".quiz-opt"));
      const explain = quizEl.querySelector(".quiz-explain");
      opts.forEach((opt, idx) => {
        opt.classList.remove("selected", "correct", "wrong");
        if (idx === answerIdx) {
          opt.classList.add("correct");
        } else if (idx === chosenIdx && chosenIdx !== answerIdx) {
          opt.classList.add("wrong");
        }
      });
      if (explain) explain.classList.remove("hidden");
    }

    document.querySelectorAll(".quiz-item[data-qid]").forEach((quizEl) => {
      const qid = quizEl.dataset.qid;
      if (quizState[qid] && Number.isInteger(quizState[qid].selected)) {
        applyQuizUI(quizEl, quizState[qid].selected);
      }
      quizEl.querySelectorAll(".quiz-opt").forEach((btn, idx) => {
        btn.addEventListener("click", () => {
          applyQuizUI(quizEl, idx);
          const correct = idx === Number(quizEl.dataset.answer);
          quizState[qid] = { selected: idx, correct };
          safeSet(STORAGE_KEYS.QUIZ, quizState);
        });
      });
    });

    // 5. Module 2 Phrases: Audio & Favorites
    document.querySelectorAll(".phrase-card[data-pid]").forEach((card) => {
      const pid = card.dataset.pid;
      const playBtn = card.querySelector(".js-clip-play");
      const favBtn = card.querySelector(".js-fav-toggle");
      const payload = {
        id: pid,
        day: currentDay,
        type: card.dataset.ptype,
        en: card.dataset.en,
        zh: card.dataset.zh,
        tip: card.dataset.tip,
        audio: card.dataset.audioRel
      };

      if (playBtn) {
        playBtn.addEventListener("click", () => {
          if (dlgAudio && !dlgAudio.paused) dlgAudio.pause();
          playClip(card.dataset.audioSrc, payload.en, playBtn);
        });
      }

      if (favBtn) {
        const updateFavBtn = (saved) => {
          favBtn.classList.toggle("active", saved);
          favBtn.textContent = saved ? "★ 已收藏" : "☆ 收藏";
        };
        updateFavBtn(isFavorite(pid));
        favBtn.addEventListener("click", () => {
          const saved = toggleFavorite(payload);
          updateFavBtn(saved);
          showToast(saved ? "已加入本地收藏夹" : "已取消收藏");
        });
      }
    });

    // 6. Module 3 Shadowing: Native Audio + MediaRecorder (graceful degradation)
    const supportsRecorder = Boolean(
      navigator.mediaDevices &&
        navigator.mediaDevices.getUserMedia &&
        window.MediaRecorder
    );

    if (!supportsRecorder) {
      document.querySelectorAll(".js-rec-controls").forEach((el) => el.classList.add("hidden"));
      document.querySelectorAll(".js-rec-fallback").forEach((el) => el.classList.remove("hidden"));
    }

    document.querySelectorAll(".shadow-card").forEach((card) => {
      const playBtn = card.querySelector(".js-clip-play");
      const enText = card.dataset.en || "";
      const audioSrc = card.dataset.audioSrc || "";

      if (playBtn) {
        playBtn.addEventListener("click", () => {
          if (dlgAudio && !dlgAudio.paused) dlgAudio.pause();
          playClip(audioSrc, enText, playBtn);
        });
      }

      if (!supportsRecorder) return;

      const recBtn = card.querySelector(".js-rec-btn");
      const replayBtn = card.querySelector(".js-rec-replay");
      const recStatus = card.querySelector(".js-rec-status");
      let mediaRecorder = null;
      let chunks = [];
      let stream = null;
      let userAudioUrl = null;
      let userAudio = null;
      let maxTimer = null;

      function stopStream() {
        if (stream) {
          stream.getTracks().forEach((t) => t.stop());
          stream = null;
        }
      }

      if (recBtn) {
        recBtn.addEventListener("click", async () => {
          if (mediaRecorder && mediaRecorder.state === "recording") {
            clearTimeout(maxTimer);
            mediaRecorder.stop();
            return;
          }

          stopSharedAudio();
          if (dlgAudio && !dlgAudio.paused) dlgAudio.pause();

          try {
            stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            chunks = [];
            mediaRecorder = new MediaRecorder(stream);

            mediaRecorder.ondataavailable = (e) => {
              if (e.data && e.data.size > 0) chunks.push(e.data);
            };

            mediaRecorder.onstop = () => {
              stopStream();
              recBtn.classList.remove("recording");
              recBtn.textContent = "🎙 重新录音";

              if (!chunks.length) return;
              const blob = new Blob(chunks, { type: mediaRecorder.mimeType || "audio/webm" });
              if (userAudioUrl) URL.revokeObjectURL(userAudioUrl);
              userAudioUrl = URL.createObjectURL(blob);
              userAudio = new Audio(userAudioUrl);

              if (replayBtn) replayBtn.classList.remove("hidden");
              if (recStatus) recStatus.textContent = "录音已保存本地，点击回放对比！";
            };

            mediaRecorder.start();
            recBtn.classList.add("recording");
            recBtn.textContent = "⏹ 停止录音";
            if (recStatus) recStatus.textContent = "正在本地录音（不上传服务器）…";

            maxTimer = setTimeout(() => {
              if (mediaRecorder && mediaRecorder.state === "recording") {
                mediaRecorder.stop();
              }
            }, 30000);
          } catch (_) {
            stopStream();
            card.querySelector(".js-rec-controls")?.classList.add("hidden");
            const fb = card.querySelector(".js-rec-fallback");
            if (fb) {
              fb.textContent = "麦克风权限未开启或当前浏览器限制录音，可直接跟读原声练习。";
              fb.classList.remove("hidden");
            }
          }
        });
      }

      if (replayBtn) {
        replayBtn.addEventListener("click", () => {
          if (!userAudio) return;
          stopSharedAudio();
          userAudio.currentTime = 0;
          userAudio.play().catch(() => {});
        });
      }
    });

    // 7. Module 3 Quick Response (3s countdown + flip card)
    document.querySelectorAll(".qr-card").forEach((card) => {
      const startBtn = card.querySelector(".js-qr-start");
      const flipBtn = card.querySelector(".js-qr-flip");
      const promptToggle = card.querySelector(".js-qr-show-prompt");
      const promptTextEl = card.querySelector(".js-qr-prompt-text");
      const countdownEl = card.querySelector(".js-qr-countdown");
      const answerBox = card.querySelector(".js-qr-answer");
      const ansPlayBtn = card.querySelector(".js-qr-ans-play");

      const promptSrc = card.dataset.promptSrc;
      const promptEn = card.dataset.promptEn;
      const ansSrc = card.dataset.ansSrc;
      const ansEn = card.dataset.ansEn;

      let cdInterval = null;

      function start3sCountdown() {
        clearInterval(cdInterval);
        if (!countdownEl) return;
        let sec = 3;
        countdownEl.classList.remove("hidden");
        countdownEl.textContent = "⏳ 思考与组织语言：" + sec + " 秒…";
        cdInterval = setInterval(() => {
          sec -= 1;
          if (sec > 0) {
            countdownEl.textContent = "⏳ 思考与组织语言：" + sec + " 秒…";
          } else {
            clearInterval(cdInterval);
            countdownEl.textContent = "🎙 时间到！请大声回答（完成后点下方翻卡对答案）";
          }
        }, 1000);
      }

      if (startBtn) {
        startBtn.addEventListener("click", () => {
          if (dlgAudio && !dlgAudio.paused) dlgAudio.pause();
          clearInterval(cdInterval);
          if (countdownEl) {
            countdownEl.classList.remove("hidden");
            countdownEl.textContent = "🔊 对方提问中，请专注听…";
          }
          playClip(promptSrc, promptEn, startBtn, {
            onEnded: start3sCountdown
          });
        });
      }

      if (promptToggle && promptTextEl) {
        promptToggle.addEventListener("click", () => {
          const hidden = promptTextEl.classList.toggle("hidden");
          promptToggle.textContent = hidden ? "👀 显示问题文字" : "隐藏问题文字";
        });
      }

      if (flipBtn && answerBox) {
        flipBtn.addEventListener("click", () => {
          const hidden = answerBox.classList.toggle("hidden");
          flipBtn.textContent = hidden ? "🔄 翻卡看推荐回答" : "收起推荐回答";
        });
      }

      if (ansPlayBtn) {
        ansPlayBtn.addEventListener("click", () => {
          if (dlgAudio && !dlgAudio.paused) dlgAudio.pause();
          playClip(ansSrc, ansEn, ansPlayBtn);
        });
      }
    });

    // 8. Module 4 Accent Drill
    document.querySelectorAll(".accent-card").forEach((card) => {
      const playBtn = card.querySelector(".js-clip-play");
      const speedBtn = card.querySelector(".js-accent-slow");
      const noteToggle = card.querySelector(".js-accent-toggle");
      const noteBox = card.querySelector(".js-accent-note");
      const src = card.dataset.audioSrc;
      const en = card.dataset.en;
      let slow = false;

      if (speedBtn) {
        speedBtn.addEventListener("click", () => {
          slow = !slow;
          speedBtn.classList.toggle("active", slow);
          speedBtn.textContent = slow ? "0.8x 已开启" : "0.8x 慢速";
        });
      }

      if (playBtn) {
        playBtn.addEventListener("click", () => {
          if (dlgAudio && !dlgAudio.paused) dlgAudio.pause();
          playClip(src, en, playBtn, { rate: slow ? 0.8 : 1.0 });
        });
      }

      if (noteToggle && noteBox) {
        noteToggle.addEventListener("click", () => {
          const hidden = noteBox.classList.toggle("hidden");
          noteToggle.textContent = hidden ? "👁 查看原文与口音解析" : "收起原文解析";
        });
      }
    });

    // 9. Bottom Check-in Button
    const checkinBtn = document.getElementById("checkin-btn");
    const checkinStatus = document.getElementById("checkin-status");

    function renderCheckinUI() {
      const done = isDayCompleted(currentDay);
      const total = Object.keys(getCompleted()).length;
      if (checkinBtn) {
        checkinBtn.classList.toggle("completed", done);
        checkinBtn.textContent = done
          ? "✅ 今日已完成打卡（点击可取消）"
          : "✅ 完成今日 15 分钟训练（打卡）";
      }
      if (checkinStatus) {
        checkinStatus.textContent = done
          ? "🎉 太棒了！第 " + currentDay + " 天已打卡，当前累计完成 " + total + " / 30 天。"
          : "完成以上 4 个模块后点击打卡，记录保存在当前设备本地。";
      }
      updateDrawerBadges();
    }

    if (checkinBtn) {
      checkinBtn.addEventListener("click", () => {
        const done = toggleDayCompleted(currentDay);
        renderCheckinUI();
        if (done) showToast("打卡成功！累计学习天数 +1");
      });
    }

    renderCheckinUI();
  }

  document.addEventListener("DOMContentLoaded", () => {
    initIndexPage();
    initDayPage();
  });
})();
