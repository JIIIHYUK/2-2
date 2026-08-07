// 저장소 최상단에서 바로 실행되는 2-2 일정 앱
const API_URL = "https://dokykizmratoozyayybc.supabase.co/functions/v1/class-calendar-api";
const API_KEY = "sb_publishable_tA33zSZ85BPd2UcdvmKj7A_aK9cBD-Q";
const DAYS_IN_WEEK = 7;
const MONTHS = ["1월","2월","3월","4월","5월","6월","7월","8월","9월","10월","11월","12월"];

const today = new Date();
const state = {
  schedules: [],
  selectedDate: dateKey(today),
  month: new Date(today.getFullYear(), today.getMonth(), 1),
  isAdmin: false,
  overloaded: false,
  token: sessionStorage.getItem("class_admin_session") || "",
};

const $ = (selector) => document.querySelector(selector);
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[char]);

function dateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}-${String(date.getDate()).padStart(2,"0")}`;
}
function fromKey(key) {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year, month - 1, day);
}
function addDays(date, amount) {
  const result = new Date(date);
  result.setDate(result.getDate() + amount);
  return result;
}
function displayDate(key, includeYear = false) {
  return new Intl.DateTimeFormat("ko-KR", { ...(includeYear ? {year:"numeric"} : {}), month:"long", day:"numeric", weekday:"short" }).format(fromKey(key));
}
function displayPeriod(item) {
  return item.start_date === item.end_date ? displayDate(item.start_date, true) : `${displayDate(item.start_date, true)} – ${displayDate(item.end_date, true)}`;
}
function isOnDate(item, key) {
  return item.start_date <= key && item.end_date >= key;
}
function monthDays(month) {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const start = addDays(first, -first.getDay());
  return Array.from({length:42}, (_, index) => addDays(start, index));
}

async function callApi(body, useToken = true) {
  const response = await fetch(API_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: API_KEY,
      ...(useToken && state.token ? {"x-class-session": state.token} : {}),
    },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  const data = await response.json().catch(() => ({error:"invalid_response"}));
  if (!response.ok) throw Object.assign(new Error(data.error || "request_failed"), {status:response.status, data});
  return data;
}

async function loadSchedules() {
  try {
    const data = await callApi({action:"schedules", afterRevision:0});
    state.schedules = data.schedules || [];
    state.isAdmin = Boolean(data.isAdmin);
    state.overloaded = Boolean(data.overloaded);
    if (!state.isAdmin && state.token) {
      state.token = "";
      sessionStorage.removeItem("class_admin_session");
    }
    render();
    $("#loading").hidden = true;
    $("#app").hidden = false;
  } catch {
    $("#loading p").textContent = "일정을 불러오지 못했습니다. 잠시 후 새로고침해 주세요.";
  }
}

function render() {
  renderAdmin();
  renderCalendar();
  renderAgenda();
  $("#overload-warning").hidden = !state.overloaded;
}

function renderAdmin() {
  $("#admin-state").hidden = !state.isAdmin;
  $("#admin-button").textContent = state.isAdmin ? "관리자 종료" : "관리자";
  $("#admin-button").classList.toggle("active", state.isAdmin);
}

function renderCalendar() {
  $("#month-title").innerHTML = `<span>${state.month.getFullYear()}</span>${MONTHS[state.month.getMonth()]}`;
  const days = monthDays(state.month);
  const weeks = Array.from({length:6}, (_, index) => days.slice(index * DAYS_IN_WEEK, index * DAYS_IN_WEEK + DAYS_IN_WEEK));
  $("#weeks").innerHTML = weeks.map((week) => {
    const startKey = dateKey(week[0]);
    const endKey = dateKey(week[6]);
    const visible = state.schedules.filter((item) => item.start_date <= endKey && item.end_date >= startKey).slice(0,3);
    const cells = week.map((day) => {
      const key = dateKey(day);
      const classes = ["day-cell", day.getMonth() !== state.month.getMonth() ? "outside" : "", key === state.selectedDate ? "selected" : ""].filter(Boolean).join(" ");
      return `<button class="${classes}" data-date="${key}" aria-pressed="${key === state.selectedDate}"><span class="${key === dateKey(today) ? "today" : ""}">${day.getDate()}</span></button>`;
    }).join("");
    const bars = visible.map((item, lane) => {
      const start = Math.max(0, Math.round((fromKey(item.start_date) - week[0]) / 86400000));
      const end = Math.min(6, Math.round((fromKey(item.end_date) - week[0]) / 86400000));
      const classes = ["event-bar", item.start_date >= startKey ? "starts" : "", item.end_date <= endKey ? "ends" : ""].filter(Boolean).join(" ");
      return `<div class="${classes}" style="grid-column:${start+1}/${end+2};grid-row:${lane+1}"><span>${esc(item.title)}</span></div>`;
    }).join("");
    return `<div class="week"><div class="day-grid">${cells}</div><div class="event-layer" aria-hidden="true">${bars}</div></div>`;
  }).join("");
  document.querySelectorAll("[data-date]").forEach((button) => button.addEventListener("click", () => { state.selectedDate = button.dataset.date; renderCalendar(); renderAgenda(); }));
}

function renderAgenda() {
  const items = state.schedules.filter((item) => isOnDate(item, state.selectedDate));
  $("#selected-date").textContent = displayDate(state.selectedDate, true);
  $("#activity-count").textContent = `${items.length}개의 활동`;
  $("#agenda-list").innerHTML = items.length ? items.map((item, index) => `<button class="agenda-item" data-item="${esc(item.id)}"><span class="agenda-index">${String(index+1).padStart(2,"0")}</span><span class="agenda-main"><small>${esc(item.subject)}</small><strong>${esc(item.title)}</strong><span>${esc(item.period)} · ${esc(item.teacher)}</span></span><span class="agenda-arrow">↗</span></button>`).join("") : `<div class="empty"><strong>등록된 일정이 없어요</strong><p>다른 날짜를 선택하거나 새 일정을 추가해 보세요.</p></div>`;
  document.querySelectorAll("[data-item]").forEach((button) => button.addEventListener("click", () => openDetail(button.dataset.item)));
}

function closeModal() {
  $("#modal-root").innerHTML = "";
}
function mountModal(content) {
  $("#modal-root").innerHTML = `<div class="modal-backdrop"><article class="modal glass">${content}</article></div>`;
  $(".modal-backdrop").addEventListener("mousedown", (event) => { if (event.target === event.currentTarget) closeModal(); });
  $(".modal-close").addEventListener("click", closeModal);
}

function openAdmin() {
  mountModal(`<button class="modal-close" aria-label="닫기">×</button><h2>관리자 모드</h2><form id="admin-form" class="form"><label>관리자 비밀번호<input name="password" type="password" inputmode="numeric" pattern="\\d{6}" maxlength="6" required autofocus></label><p id="admin-error" class="form-error" hidden>비밀번호가 맞지 않아요.</p><button class="primary">관리자 전환</button></form>`);
  $("#admin-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = event.currentTarget.querySelector("button[type=submit],button:not([type])");
    button.disabled = true;
    button.textContent = "확인 중...";
    try {
      const password = new FormData(event.currentTarget).get("password");
      const data = await callApi({action:"login", studentId:"권순범 선생님", password}, false);
      state.token = data.token;
      sessionStorage.setItem("class_admin_session", state.token);
      closeModal();
      await loadSchedules();
    } catch {
      $("#admin-error").hidden = false;
      button.disabled = false;
      button.textContent = "관리자 전환";
    }
  });
}

async function leaveAdmin() {
  try { if (state.token) await callApi({action:"logout"}); } catch {}
  state.token = "";
  state.isAdmin = false;
  sessionStorage.removeItem("class_admin_session");
  await loadSchedules();
}

function openScheduleForm(item = null) {
  const title = item ? "일정 수정" : "일정 추가";
  const start = item?.start_date || state.selectedDate;
  const end = item?.end_date || state.selectedDate;
  mountModal(`<button class="modal-close" aria-label="닫기">×</button><h2>${title}</h2><form id="schedule-form" class="form">
    <label>활동 이름<input name="title" maxlength="80" required value="${esc(item?.title || "")}" placeholder="예: 과학 실험"></label>
    <div class="form-row"><label>활동 날짜<input name="startDate" type="date" required value="${start}"></label><label>활동 끝나는 날짜<input name="endDate" type="date" required value="${end}"></label></div>
    <div class="form-row"><label>담당 선생님<input name="teacher" maxlength="50" required value="${esc(item?.teacher || "")}" placeholder="예: 김하늘 선생님"></label><label>교시<input name="period" maxlength="30" required value="${esc(item?.period || "")}" placeholder="예: 3–4교시"></label></div>
    <label>활동 부속 설명<textarea name="details" maxlength="1000" rows="4" placeholder="활동 내용을 자세히 적어 주세요.">${esc(item?.details || "")}</textarea></label>
    <div class="form-row"><label>준비물<input name="supplies" maxlength="300" value="${esc(item?.supplies || "")}" placeholder="예: 필기도구, 활동지"></label><label>교과<input name="subject" maxlength="30" required value="${esc(item?.subject || "")}" placeholder="예: 과학"></label></div>
    <p id="schedule-error" class="form-error" hidden>저장하지 못했습니다. 입력 내용을 확인해 주세요.</p><button class="primary">${item ? "수정 저장" : "일정 저장"}</button>
  </form>`);
  $("#schedule-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = event.currentTarget.querySelector("button");
    button.disabled = true;
    button.textContent = "저장 중...";
    const values = Object.fromEntries(new FormData(event.currentTarget));
    try {
      const data = await callApi({action:item ? "update_schedule" : "add_schedule", id:item?.id, ...values, clientCreatedAt:new Date().toISOString()});
      state.selectedDate = data.schedule.start_date;
      const date = fromKey(data.schedule.start_date);
      state.month = new Date(date.getFullYear(), date.getMonth(), 1);
      closeModal();
      await loadSchedules();
    } catch {
      $("#schedule-error").hidden = false;
      button.disabled = false;
      button.textContent = item ? "수정 저장" : "일정 저장";
    }
  });
}

function openDetail(id) {
  const item = state.schedules.find((entry) => entry.id === id);
  if (!item) return;
  mountModal(`<button class="modal-close" aria-label="닫기">×</button><p class="overline">${esc(item.subject)}</p><h2>${esc(item.title)}</h2><p class="detail-date">${esc(displayPeriod(item))}</p><dl class="detail-grid"><div><dt>담당 선생님</dt><dd>${esc(item.teacher)}</dd></div><div><dt>교시</dt><dd>${esc(item.period)}</dd></div><div class="full"><dt>활동 상세</dt><dd>${esc(item.details || "추가 설명이 없습니다.")}</dd></div><div class="full"><dt>준비물</dt><dd>${esc(item.supplies || "별도 준비물이 없습니다.")}</dd></div></dl><p class="created-by">${esc(item.created_by)} 계정이 추가한 일정</p>${state.isAdmin ? `<div class="admin-actions"><button id="edit-item" class="quiet">일정 수정</button><button id="delete-item" class="danger">일정 삭제</button></div>` : ""}`);
  if (state.isAdmin) {
    $("#edit-item").addEventListener("click", () => openScheduleForm(item));
    $("#delete-item").addEventListener("click", async () => {
      if (!confirm(`“${item.title}” 일정을 삭제할까요?`)) return;
      try { await callApi({action:"delete_schedule", id:item.id}); closeModal(); await loadSchedules(); }
      catch { alert("일정을 삭제하지 못했습니다."); }
    });
  }
}

$("#prev-month").addEventListener("click", () => { state.month = new Date(state.month.getFullYear(), state.month.getMonth()-1, 1); renderCalendar(); });
$("#next-month").addEventListener("click", () => { state.month = new Date(state.month.getFullYear(), state.month.getMonth()+1, 1); renderCalendar(); });
$("#today-button").addEventListener("click", () => { state.month = new Date(today.getFullYear(), today.getMonth(), 1); state.selectedDate = dateKey(today); render(); });
$("#add-button").addEventListener("click", () => openScheduleForm());
$("#admin-button").addEventListener("click", () => state.isAdmin ? leaveAdmin() : openAdmin());
$("#leave-admin").addEventListener("click", leaveAdmin);

loadSchedules();
setInterval(loadSchedules, 15000);
