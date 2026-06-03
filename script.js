// Synapse Kliensoldali Logika

let currentUser = null;
let currentView = 'dashboard';
let activeChatGroupId = null;
let pollingInterval = null;
let messageListCache = [];

// Inicializálás az oldal betöltődésekor
document.addEventListener("DOMContentLoaded", () => {
    // Ellenőrizzük, hogy van-e elmentett munkamenet a LocalStorage-ban
    const savedUser = localStorage.getItem("synapse_user");
    if (savedUser) {
        try {
            currentUser = JSON.parse(savedUser);
            showAppScreen();
        } catch (e) {
            localStorage.removeItem("synapse_user");
            showAuthScreen();
        }
    } else {
        showAuthScreen();
    }
    
    // Globális kattintás figyelés modal bezáráshoz ha a háttérre kattint a felhasználó
    window.addEventListener("click", (e) => {
        const modal = document.getElementById("create-group-modal");
        if (e.target === modal) {
            closeCreateGroupModal();
        }
    });
});

// ------------------ NÉZET KEZELÉS ------------------

function showAuthScreen() {
    document.getElementById("auth-screen").classList.remove("hidden");
    document.getElementById("app-screen").classList.add("hidden");
    stopPolling();
}

function showAppScreen() {
    document.getElementById("auth-screen").classList.add("hidden");
    document.getElementById("app-screen").classList.remove("hidden");
    
    // Felhasználói kártya beállítása az oldalsávban
    const avatar = document.getElementById("user-avatar");
    avatar.innerText = currentUser.username.substring(0, 2).toUpperCase();
    avatar.style.backgroundColor = currentUser.avatar_color || '#8b5cf6';
    
    document.getElementById("user-display-name").innerText = currentUser.username;
    document.getElementById("user-display-bio").innerText = currentUser.bio || "Online";
    
    // Alapértelmezett nézet betöltése
    switchView('dashboard');
    
    // Automatikus frissítés (polling) elindítása
    startPolling();
}

function switchView(viewId) {
    currentView = viewId;
    activeChatGroupId = null;
    messageListCache = [];
    
    // Minden nézet elrejtése
    document.querySelectorAll(".content-view").forEach(view => {
        view.classList.remove("active-view");
    });
    
    // Minden navigációs link aktív állapotának törlése
    document.querySelectorAll(".nav-link").forEach(link => {
        link.classList.remove("active");
    });
    
    // Aktuális nézet megjelenítése
    const targetView = document.getElementById(`view-${viewId}`);
    if (targetView) {
        targetView.classList.add("active-view");
    }
    
    // Aktuális navigációs gomb kijelölése
    const targetLink = document.getElementById(`nav-${viewId}`);
    if (targetLink) {
        targetLink.classList.add("active");
    }
    
    // Adatok betöltése az adott nézethez
    if (viewId === 'dashboard') {
        loadDashboardStats();
    } else if (viewId === 'groups') {
        loadGroups();
    } else if (viewId === 'users') {
        loadUsers();
    } else if (viewId === 'profile') {
        loadProfileData();
    }
}

function switchAuthTab(tab) {
    const loginForm = document.getElementById("login-form");
    const registerForm = document.getElementById("register-form");
    const loginTab = document.getElementById("tab-login-btn");
    const registerTab = document.getElementById("tab-register-btn");
    
    if (tab === 'login') {
        loginForm.classList.add("active-form");
        registerForm.classList.remove("active-form");
        loginTab.classList.add("active");
        registerTab.classList.remove("active");
    } else {
        loginForm.classList.remove("active-form");
        registerForm.classList.add("active-form");
        loginTab.classList.remove("active");
        registerTab.classList.add("active");
    }
}

function selectColor(element, color) {
    // Eltávolítjuk a kijelölést a többi színről
    document.querySelectorAll(".color-dot").forEach(dot => {
        dot.classList.remove("selected");
    });
    element.classList.add("selected");
    document.getElementById("register-avatar-color").value = color;
}

// ------------------ API ÉS HTTP SEGÉDFÜGGVÉNYEK ------------------

async function apiRequest(path, method = "GET", body = null) {
    const url = path;
    const headers = {
        "Content-Type": "application/json"
    };
    
    if (currentUser && currentUser.token) {
        headers["X-Session-Token"] = currentUser.token;
    }
    
    const config = {
        method,
        headers
    };
    
    if (body) {
        config.body = JSON.stringify(body);
    }
    
    try {
        const response = await fetch(url, config);
        
        if (response.status === 401) {
            // Lejárt vagy érvénytelen munkamenet
            handleLogout();
            showToast("A munkamenet lejárt, kérjük jelentkezzen be újra!", "error");
            throw new Error("Unauthorized");
        }
        
        const data = await response.json();
        
        if (!response.ok) {
            throw new Error(data.error || "Hálózati hiba történt.");
        }
        
        return data;
    } catch (error) {
        if (error.message !== "Unauthorized") {
            console.error(`API Hiba (${path}):`, error);
        }
        throw error;
    }
}

// ------------------ TOAST ÉRTESÍTÉSEK ------------------

function showToast(message, type = "info") {
    const container = document.getElementById("toast-container");
    const toast = document.createElement("div");
    toast.className = `toast toast-${type}`;
    
    let icon = "ℹ️";
    if (type === "success") icon = "✅";
    if (type === "error") icon = "❌";
    
    toast.innerHTML = `<span>${icon}</span> <span>${message}</span>`;
    container.appendChild(toast);
    
    // Kis csúsztatási animáció indítása a böngésző renderelése után
    setTimeout(() => {
        toast.classList.add("show");
    }, 10);
    
    // Eltávolítás 4 másodperc múlva
    setTimeout(() => {
        toast.classList.remove("show");
        setTimeout(() => {
            toast.remove();
        }, 400);
    }, 4000);
}

// ------------------ HITELESÍTÉSI KEZELŐK ------------------

async function handleRegister(event) {
    event.preventDefault();
    const username = document.getElementById("register-username").value;
    const password = document.getElementById("register-password").value;
    const bio = document.getElementById("register-bio").value;
    const avatar_color = document.getElementById("register-avatar-color").value;
    
    try {
        const data = await apiRequest("/api/register", "POST", {
            username,
            password,
            bio,
            avatar_color
        });
        
        currentUser = data;
        localStorage.setItem("synapse_user", JSON.stringify(currentUser));
        showAppScreen();
        showToast(`Sikeres regisztráció! Üdvözlünk, ${username}!`, "success");
        
        // Űrlap alaphelyzetbe állítása
        event.target.reset();
    } catch (error) {
        showToast(error.message, "error");
    }
}

async function handleLogin(event) {
    event.preventDefault();
    const username = document.getElementById("login-username").value;
    const password = document.getElementById("login-password").value;
    
    try {
        const data = await apiRequest("/api/login", "POST", {
            username,
            password
        });
        
        currentUser = data;
        localStorage.setItem("synapse_user", JSON.stringify(currentUser));
        showAppScreen();
        showToast(`Sikeres bejelentkezés! Üdv újra, ${username}!`, "success");
        
        // Űrlap alaphelyzetbe állítása
        event.target.reset();
    } catch (error) {
        showToast(error.message, "error");
    }
}

function handleLogout() {
    currentUser = null;
    localStorage.removeItem("synapse_user");
    showAuthScreen();
    showToast("Sikeresen kijelentkeztél.", "info");
}

// ------------------ TARTALOM BETÖLTÉSEK ------------------

async function loadDashboardStats() {
    try {
        const users = await apiRequest("/api/users");
        const groups = await apiRequest("/api/groups");
        
        document.getElementById("stat-total-users").innerText = users.length;
        document.getElementById("stat-total-groups").innerText = groups.length;
        document.getElementById("welcome-text").innerText = `Szia, ${currentUser.username}! Örülünk, hogy újra itt vagy.`;
    } catch (error) {
        console.error("Dashboard statisztika hiba:", error);
    }
}

async function loadUsers() {
    try {
        const users = await apiRequest("/api/users");
        const grid = document.getElementById("users-grid");
        grid.innerHTML = "";
        
        if (users.length === 0) {
            grid.innerHTML = '<div class="loading-indicator">Nincsenek regisztrált tagok.</div>';
            return;
        }
        
        users.forEach(user => {
            const card = document.createElement("div");
            card.className = "user-card glass";
            
            const initial = user.username.substring(0, 2).toUpperCase();
            const color = user.avatar_color || '#8b5cf6';
            const cleanBio = user.bio || "Nincs bemutatkozás megadva.";
            const isSelf = user.username === currentUser.username ? " (Te)" : "";
            
            // Dátum formázás
            let formattedDate = "";
            if (user.created_at) {
                const date = new Date(user.created_at.replace(" ", "T")); // SQLite formátum javítás
                formattedDate = `Regisztrált: ${date.toLocaleDateString('hu-HU')}`;
            }
            
            card.innerHTML = `
                <div class="user-avatar-large" style="background-color: ${color};">${initial}</div>
                <h4>${escapeHTML(user.username)}${isSelf}</h4>
                <div class="bio">${escapeHTML(cleanBio)}</div>
                <div class="joined-date">${formattedDate}</div>
            `;
            grid.appendChild(card);
        });
    } catch (error) {
        console.error("Hiba a felhasználók betöltésekor:", error);
    }
}

async function loadGroups() {
    try {
        const groups = await apiRequest("/api/groups");
        const grid = document.getElementById("groups-grid");
        grid.innerHTML = "";
        
        if (groups.length === 0) {
            grid.innerHTML = '<div class="loading-indicator">Nincsenek elérhető csoportok. Hozz létre egyet!</div>';
            return;
        }
        
        groups.forEach(group => {
            const card = document.createElement("div");
            card.className = "group-card glass";
            
            const desc = group.description || "Nincs leírás a csoporthoz.";
            
            let actionBtnHTML = "";
            if (group.is_member) {
                actionBtnHTML = `<button class="action-btn open-btn" onclick="openGroupChat(${group.id}, '${escapeQuote(group.name)}', '${escapeQuote(desc)}', ${group.member_count})">Csevegés megnyitása</button>`;
            } else {
                actionBtnHTML = `<button class="action-btn join-btn" onclick="joinGroup(${group.id})">Csatlakozás</button>`;
            }
            
            card.innerHTML = `
                <div class="group-card-header">
                    <h4>${escapeHTML(group.name)}</h4>
                </div>
                <div class="desc">${escapeHTML(desc)}</div>
                <div class="group-card-meta">
                    <span class="group-creator">Alapító: ${escapeHTML(group.created_by)}</span>
                    <span class="member-count-tag">👥 ${group.member_count} tag</span>
                </div>
                ${actionBtnHTML}
            `;
            grid.appendChild(card);
        });
    } catch (error) {
        console.error("Csoportok betöltése hiba:", error);
    }
}

async function joinGroup(groupId) {
    try {
        await apiRequest("/api/groups/join", "POST", { group_id: groupId });
        showToast("Sikeresen csatlakoztál a csoporthoz!", "success");
        loadGroups();
    } catch (error) {
        showToast(error.message, "error");
    }
}

function loadProfileData() {
    const avatar = document.getElementById("profile-avatar");
    avatar.innerText = currentUser.username.substring(0, 2).toUpperCase();
    avatar.style.backgroundColor = currentUser.avatar_color || '#8b5cf6';
    
    document.getElementById("profile-username").innerText = currentUser.username;
    document.getElementById("profile-bio").innerText = currentUser.bio || "Nincs bemutatkozás megadva.";
    
    // Regisztrációs dátum lekérése a listából
    fetchUserProfileDate();
}

async function fetchUserProfileDate() {
    try {
        const users = await apiRequest("/api/users");
        const me = users.find(u => u.username === currentUser.username);
        if (me && me.created_at) {
            const date = new Date(me.created_at.replace(" ", "T"));
            document.getElementById("profile-created-at").innerText = date.toLocaleString('hu-HU');
        } else {
            document.getElementById("profile-created-at").innerText = "Ismeretlen";
        }
    } catch (e) {
        document.getElementById("profile-created-at").innerText = "Hiba a lekérdezésben";
    }
}

// ------------------ MODAL KEZELŐK ------------------

function openCreateGroupModal() {
    document.getElementById("create-group-modal").classList.remove("hidden");
    document.getElementById("new-group-name").focus();
}

function closeCreateGroupModal() {
    document.getElementById("create-group-modal").classList.add("hidden");
    document.getElementById("new-group-name").value = "";
    document.getElementById("new-group-desc").value = "";
}

async function handleCreateGroup(event) {
    event.preventDefault();
    const name = document.getElementById("new-group-name").value;
    const description = document.getElementById("new-group-desc").value;
    
    try {
        const data = await apiRequest("/api/groups/create", "POST", {
            name,
            description
        });
        
        closeCreateGroupModal();
        showToast("Csoport sikeresen létrehozva!", "success");
        
        // Frissítjük a csoportok listáját
        await loadGroups();
        
        // Azonnal belépünk az új csoport chatjébe
        openGroupChat(data.group_id, name, description, 1);
    } catch (error) {
        showToast(error.message, "error");
    }
}

// ------------------ CHAT / CSEVEGŐ KEZELŐK ------------------

function openGroupChat(groupId, groupName, groupDescription, memberCount) {
    activeChatGroupId = groupId;
    messageListCache = [];
    
    document.getElementById("chat-current-group-id").value = groupId;
    document.getElementById("chat-group-name").innerText = groupName;
    document.getElementById("chat-group-description").innerText = groupDescription;
    document.getElementById("chat-group-members").innerText = memberCount;
    
    // Töröljük a régi üzenetek listáját és az inputot
    document.getElementById("chat-messages-area").innerHTML = '<div class="loading-indicator">Üzenetek betöltése...</div>';
    document.getElementById("chat-message-input").value = "";
    
    // Megjelenítjük a chat nézetet
    document.querySelectorAll(".content-view").forEach(view => {
        view.classList.remove("active-view");
    });
    document.getElementById("view-chat").classList.add("active-view");
    
    // Lekérjük az üzeneteket azonnal
    loadMessages(true);
}

async function loadMessages(forceScroll = false) {
    if (!activeChatGroupId) return;
    
    try {
        const messages = await apiRequest(`/api/messages?group_id=${activeChatGroupId}`);
        const chatArea = document.getElementById("chat-messages-area");
        
        // Ellenőrizzük, hogy változott-e az üzenetek listája a cache-hez képest
        if (JSON.stringify(messages) === JSON.stringify(messageListCache)) {
            return; // Nincs változás, nem kell újrarenderelni
        }
        
        messageListCache = messages;
        chatArea.innerHTML = "";
        
        if (messages.length === 0) {
            chatArea.innerHTML = '<div class="loading-indicator" style="font-style: normal; opacity: 0.5;">Ez a beszélgetés kezdete. Küldj egy üzenetet!</div>';
            return;
        }
        
        messages.forEach(msg => {
            const wrapper = document.createElement("div");
            const isOwn = msg.sender === currentUser.username;
            wrapper.className = `chat-bubble-wrapper ${isOwn ? 'own-message' : ''}`;
            
            const initial = msg.sender.substring(0, 2).toUpperCase();
            const avatarColor = msg.avatar_color || '#8b5cf6';
            
            // Időbélyeg formázás
            let timeStr = "";
            if (msg.created_at) {
                const date = new Date(msg.created_at.replace(" ", "T"));
                timeStr = date.toLocaleTimeString('hu-HU', { hour: '2-digit', minute: '2-digit' });
            }
            
            wrapper.innerHTML = `
                ${isOwn ? '' : `<div class="chat-msg-avatar" style="background-color: ${avatarColor};">${initial}</div>`}
                <div class="chat-msg-content-box">
                    <div class="chat-msg-header">
                        <span class="sender">${escapeHTML(msg.sender)}</span>
                        <span class="time">${timeStr}</span>
                    </div>
                    <div class="chat-msg-body">${escapeHTML(msg.content)}</div>
                </div>
            `;
            chatArea.appendChild(wrapper);
        });
        
        // Lapozás a legutolsó üzenethez
        if (forceScroll || isNearBottom(chatArea)) {
            scrollToBottom(chatArea);
        }
    } catch (error) {
        console.error("Hiba az üzenetek betöltésekor:", error);
    }
}

async function handleSendMessage(event) {
    event.preventDefault();
    const groupId = document.getElementById("chat-current-group-id").value;
    const input = document.getElementById("chat-message-input");
    const content = input.value.trim();
    
    if (!content) return;
    
    // Mező kiürítése a jobb UX-ért
    input.value = "";
    
    try {
        await apiRequest("/api/messages/send", "POST", {
            group_id: parseInt(groupId),
            content
        });
        
        // Frissítünk azonnal
        await loadMessages(true);
    } catch (error) {
        showToast(error.message, "error");
    }
}

// ------------------ AUTO-POLLING IDŐZÍTŐ ------------------

function startPolling() {
    stopPolling();
    // 2 másodpercenként frissítünk
    pollingInterval = setInterval(() => {
        if (!currentUser) return;
        
        if (currentView === 'dashboard') {
            loadDashboardStats();
        } else if (currentView === 'groups') {
            loadGroups();
        } else if (currentView === 'users') {
            loadUsers();
        } else if (activeChatGroupId !== null) {
            loadMessages();
        }
    }, 2000);
}

function stopPolling() {
    if (pollingInterval) {
        clearInterval(pollingInterval);
        pollingInterval = null;
    }
}

// ------------------ SEGÉDFÜGGVÉNYEK ------------------

function escapeHTML(str) {
    if (!str) return "";
    return str.replace(/[&<>'"]/g, 
        tag => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            "'": '&#39;',
            '"': '&quot;'
        }[tag] || tag)
    );
}

function escapeQuote(str) {
    if (!str) return "";
    return str.replace(/'/g, "\\'");
}

function isNearBottom(element) {
    // Ha a görgetősáv a legaljától számítva 150px-en belül van
    return element.scrollHeight - element.scrollTop - element.clientHeight < 150;
}

function scrollToBottom(element) {
    element.scrollTop = element.scrollHeight;
}
