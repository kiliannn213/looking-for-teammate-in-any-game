import os
import sys
import json
import sqlite3
import hashlib
import uuid
import urllib.parse
import webbrowser
from http.server import BaseHTTPRequestHandler, HTTPServer
from socketserver import ThreadingMixIn

# Alkalmazás könyvtár és adatbázis beállítások
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(BASE_DIR, "synapse.db")

# Memóriában tárolt munkamenetek (Session Token -> Felhasználónév)
SESSIONS = {}

def get_db():
    """Visszaad egy SQLite adatbázis kapcsolatot."""
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn

def init_db():
    """Inicializálja a szükséges adatbázis táblákat és alapértelmezett adatokat."""
    conn = get_db()
    cursor = conn.cursor()
    
    # Felhasználók tábla
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        salt TEXT NOT NULL,
        bio TEXT,
        avatar_color TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )""")
    
    # Csoportok tábla
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS groups (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT UNIQUE NOT NULL,
        description TEXT,
        created_by TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )""")
    
    # Csoporttagok tábla
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS group_members (
        group_id INTEGER,
        username TEXT,
        PRIMARY KEY (group_id, username),
        FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE
    )""")
    
    # Üzenetek tábla
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        group_id INTEGER,
        sender TEXT,
        content TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE
    )""")
    
    conn.commit()
    
    # Alapértelmezett csoport létrehozása, ha még nincs egyetlen csoport sem
    cursor.execute("SELECT COUNT(*) FROM groups")
    if cursor.fetchone()[0] == 0:
        cursor.execute(
            "INSERT INTO groups (name, description, created_by) VALUES (?, ?, ?)",
            ("Közösségi lobby", "Mindenki számára nyitott beszélgető szoba.", "Rendszer")
        )
        conn.commit()
        print("[DB] Alapértelmezett csoport 'Közösségi lobby' létrehozva.")
        
    conn.close()
    print("[DB] Adatbázis inicializálása sikeres.")

class ThreadedHTTPServer(ThreadingMixIn, HTTPServer):
    """Többszálú HTTP szerver a gyorsabb válaszidőkért és a nem-blokkoló működésért."""
    daemon_threads = True

class SynapseRequestHandler(BaseHTTPRequestHandler):
    """HTTP kérések kezelője a Synapse backendhez."""
    
    def log_message(self, format, *args):
        # A Geany konzol tisztán tartása végett csak a fontosabb dolgokat naplózzuk
        pass

    def send_json(self, data, status_code=200):
        """JSON formátumú válasz küldése a kliensnek."""
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Session-Token")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.end_headers()
        self.wfile.write(json.dumps(data).encode("utf-8"))

    def do_OPTIONS(self):
        """CORS pre-flight kérések kezelése."""
        self.send_response(200)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Session-Token")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.end_headers()

    def get_current_user(self):
        """Megkeresi a felhasználót a kérés 'X-Session-Token' fejléce alapján."""
        token = self.headers.get("X-Session-Token")
        if token and token in SESSIONS:
            return SESSIONS[token]
        return None

    def read_post_json(self):
        """Beolvassa és elemzi a POST kéréssel érkező JSON adatot."""
        try:
            content_length = int(self.headers.get("Content-Length", 0))
            post_data = self.rfile.read(content_length)
            return json.loads(post_data.decode("utf-8"))
        except Exception:
            return {}

    def do_GET(self):
        # API kérések feldolgozása
        parsed_url = urllib.parse.urlparse(self.path)
        path = parsed_url.path
        query = urllib.parse.parse_qs(parsed_url.query)

        if path.startswith("/api/"):
            # Felhasználó hitelesítés ellenőrzése (kivéve regisztráció/bejelentkezés)
            current_user = self.get_current_user()
            if not current_user:
                self.send_json({"error": "Hozzáférés megtagadva. Érvénytelen vagy hiányzó munkamenet."}, 401)
                return

            if path == "/api/users":
                self.handle_get_users()
            elif path == "/api/groups":
                self.handle_get_groups(current_user)
            elif path == "/api/messages":
                group_id = query.get("group_id", [None])[0]
                self.handle_get_messages(group_id)
            else:
                self.send_json({"error": "Endpoint nem található"}, 404)
        else:
            # Statikus fájlok kiszolgálása
            self.serve_static_file(path)

    def do_POST(self):
        parsed_url = urllib.parse.urlparse(self.path)
        path = parsed_url.path

        # Nyilvános API-k (nincs szükség bejelentkezésre)
        if path == "/api/register":
            self.handle_register()
            return
        elif path == "/api/login":
            self.handle_login()
            return

        # Védett API-k (szükséges a bejelentkezés)
        current_user = self.get_current_user()
        if not current_user:
            self.send_json({"error": "Hozzáférés megtagadva. Érvénytelen vagy hiányzó munkamenet."}, 401)
            return

        if path == "/api/groups/create":
            self.handle_create_group(current_user)
        elif path == "/api/groups/join":
            self.handle_join_group(current_user)
        elif path == "/api/messages/send":
            self.handle_send_message(current_user)
        else:
            self.send_json({"error": "Endpoint nem található"}, 404)

    # ------------------ API KEZELŐK ------------------

    def handle_register(self):
        data = self.read_post_json()
        username = data.get("username", "").strip()
        password = data.get("password", "")
        bio = data.get("bio", "").strip()
        avatar_color = data.get("avatar_color", "#8b5cf6") # Alapértelmezett lila

        if not username or not password:
            self.send_json({"error": "A felhasználónév és jelszó megadása kötelező!"}, 400)
            return

        if len(username) < 3 or len(username) > 20:
            self.send_json({"error": "A felhasználónévnek 3 és 20 karakter között kell lennie!"}, 400)
            return

        salt = uuid.uuid4().hex
        password_hash = hashlib.sha256((password + salt).encode("utf-8")).hexdigest()

        conn = get_db()
        cursor = conn.cursor()
        try:
            cursor.execute(
                "INSERT INTO users (username, password_hash, salt, bio, avatar_color) VALUES (?, ?, ?, ?, ?)",
                (username, password_hash, salt, bio, avatar_color)
            )
            # Automatikus hozzáadás a Közösségi lobbyhoz
            cursor.execute("SELECT id FROM groups WHERE name = ?", ("Közösségi lobby",))
            lobby = cursor.fetchone()
            if lobby:
                cursor.execute(
                    "INSERT INTO group_members (group_id, username) VALUES (?, ?)",
                    (lobby["id"], username)
                )
            
            conn.commit()
            
            # Munkamenet indítása
            token = uuid.uuid4().hex
            SESSIONS[token] = username
            
            self.send_json({
                "success": True,
                "token": token,
                "username": username,
                "avatar_color": avatar_color,
                "bio": bio
            })
        except sqlite3.IntegrityError:
            self.send_json({"error": "Ez a felhasználónév már foglalt!"}, 400)
        finally:
            conn.close()

    def handle_login(self):
        data = self.read_post_json()
        username = data.get("username", "").strip()
        password = data.get("password", "")

        if not username or not password:
            self.send_json({"error": "Felhasználónév és jelszó szükséges!"}, 400)
            return

        conn = get_db()
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM users WHERE username = ?", (username,))
        user = cursor.fetchone()
        conn.close()

        if not user:
            self.send_json({"error": "Hibás felhasználónév vagy jelszó!"}, 400)
            return

        # Jelszó ellenőrzése
        salt = user["salt"]
        expected_hash = hashlib.sha256((password + salt).encode("utf-8")).hexdigest()
        
        if expected_hash == user["password_hash"]:
            token = uuid.uuid4().hex
            SESSIONS[token] = username
            self.send_json({
                "success": True,
                "token": token,
                "username": user["username"],
                "avatar_color": user["avatar_color"],
                "bio": user["bio"]
            })
        else:
            self.send_json({"error": "Hibás felhasználónév vagy jelszó!"}, 400)

    def handle_get_users(self):
        conn = get_db()
        cursor = conn.cursor()
        cursor.execute("SELECT username, bio, avatar_color, created_at FROM users ORDER BY username ASC")
        users = [dict(row) for row in cursor.fetchall()]
        conn.close()
        self.send_json(users)

    def handle_get_groups(self, current_user):
        conn = get_db()
        cursor = conn.cursor()
        
        # Csoportok lekérdezése tagok számával és hogy a jelenlegi felhasználó tagja-e
        cursor.execute("""
        SELECT g.id, g.name, g.description, g.created_by, g.created_at,
               (SELECT COUNT(*) FROM group_members WHERE group_id = g.id) as member_count,
               EXISTS(SELECT 1 FROM group_members WHERE group_id = g.id AND username = ?) as is_member
        FROM groups g
        ORDER BY g.name ASC
        """, (current_user,))
        
        groups = []
        for row in cursor.fetchall():
            group_dict = dict(row)
            # SQLite EXISTS 1/0 értékkel tér vissza, konvertáljuk booleanre
            group_dict["is_member"] = bool(group_dict["is_member"])
            groups.append(group_dict)
            
        conn.close()
        self.send_json(groups)

    def handle_create_group(self, current_user):
        data = self.read_post_json()
        name = data.get("name", "").strip()
        description = data.get("description", "").strip()

        if not name:
            self.send_json({"error": "A csoport neve nem lehet üres!"}, 400)
            return

        if len(name) < 3 or len(name) > 30:
            self.send_json({"error": "A csoport nevének 3 és 30 karakter között kell lennie!"}, 400)
            return

        conn = get_db()
        cursor = conn.cursor()
        try:
            cursor.execute(
                "INSERT INTO groups (name, description, created_by) VALUES (?, ?, ?)",
                (name, description, current_user)
            )
            group_id = cursor.lastrowid
            
            # A készítő automatikusan taggá válik
            cursor.execute(
                "INSERT INTO group_members (group_id, username) VALUES (?, ?)",
                (group_id, current_user)
            )
            conn.commit()
            self.send_json({"success": True, "group_id": group_id})
        except sqlite3.IntegrityError:
            self.send_json({"error": "Már létezik csoport ilyen névvel!"}, 400)
        finally:
            conn.close()

    def handle_join_group(self, current_user):
        data = self.read_post_json()
        group_id = data.get("group_id")

        if not group_id:
            self.send_json({"error": "Csoport azonosító szükséges!"}, 400)
            return

        conn = get_db()
        cursor = conn.cursor()
        try:
            cursor.execute(
                "INSERT INTO group_members (group_id, username) VALUES (?, ?)",
                (group_id, current_user)
            )
            conn.commit()
            self.send_json({"success": True})
        except sqlite3.IntegrityError:
            # Már tagja a csoportnak
            self.send_json({"success": True, "message": "Már tagja vagy ennek a csoportnak!"})
        finally:
            conn.close()

    def handle_get_messages(self, group_id):
        if not group_id:
            self.send_json({"error": "Csoport azonosító szükséges!"}, 400)
            return

        conn = get_db()
        cursor = conn.cursor()
        
        # Lekérjük az üzeneteket, hozzákapcsolva a küldő avatar színét
        cursor.execute("""
        SELECT m.id, m.group_id, m.sender, m.content, m.created_at, u.avatar_color
        FROM messages m
        LEFT JOIN users u ON m.sender = u.username
        WHERE m.group_id = ?
        ORDER BY m.created_at ASC
        """, (group_id,))
        
        messages = [dict(row) for row in cursor.fetchall()]
        conn.close()
        self.send_json(messages)

    def handle_send_message(self, current_user):
        data = self.read_post_json()
        group_id = data.get("group_id")
        content = data.get("content", "").strip()

        if not group_id or not content:
            self.send_json({"error": "Hiányzó adatok (csoport ID vagy üzenet tartalom)!"}, 400)
            return

        conn = get_db()
        cursor = conn.cursor()
        
        # Biztonsági ellenőrzés: a felhasználó tagja-e a csoportnak?
        cursor.execute(
            "SELECT 1 FROM group_members WHERE group_id = ? AND username = ?",
            (group_id, current_user)
        )
        if not cursor.fetchone():
            conn.close()
            self.send_json({"error": "Csak olyan csoportba küldhetsz üzenetet, aminek tagja vagy!"}, 403)
            return

        cursor.execute(
            "INSERT INTO messages (group_id, sender, content) VALUES (?, ?, ?)",
            (group_id, current_user, content)
        )
        conn.commit()
        conn.close()
        self.send_json({"success": True})

    # ---------------- Statikus Fájl Kiszolgáló ----------------

    def serve_static_file(self, path):
        """Kiszolgálja a HTML, CSS, JS statikus állományokat."""
        # Alapértelmezett fájl
        if path == "/" or path == "":
            file_name = "index.html"
        else:
            # Eltávolítjuk a kezdő perjelet
            file_name = path.lstrip("/")

        # Biztonsági ellenőrzés: ne léphessen ki a könyvtárból
        file_path = os.path.normpath(os.path.join(BASE_DIR, file_name))
        if not file_path.startswith(BASE_DIR):
            self.send_response(403)
            self.end_headers()
            self.wfile.write("Hozzáférés megtagadva".encode("utf-8"))
            return

        # Fájl kiterjesztésének lekérdezése és Mime-type meghatározása
        _, ext = os.path.splitext(file_path)
        content_types = {
            ".html": "text/html; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".js": "application/javascript; charset=utf-8",
            ".png": "image/png",
            ".jpg": "image/jpeg",
            ".gif": "image/gif",
            ".ico": "image/x-icon"
        }
        content_type = content_types.get(ext.lower(), "application/octet-stream")

        if os.path.exists(file_path) and os.path.isfile(file_path):
            try:
                with open(file_path, "rb") as f:
                    content = f.read()
                self.send_response(200)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(content)))
                self.end_headers()
                self.wfile.write(content)
            except Exception as e:
                self.send_response(500)
                self.end_headers()
                self.wfile.write(f"Belső szerver hiba: {str(e)}".encode("utf-8"))
        else:
            # Ha nem található a fájl, de az API nem volt meccselve, adjunk vissza 404-et
            self.send_response(404)
            self.end_headers()
            self.wfile.write("Fájl nem található".encode("utf-8"))

# Szerver indítása
def run(port=8000):
    # Ha környezeti változóból jön a port (pl. Render/Koyeb esetén), használjuk azt
    env_port = os.environ.get("PORT")
    is_hosted = env_port is not None
    if env_port:
        port = int(env_port)

    init_db()
    
    server_address = ("", port)
    
    # Próbáljuk meg elindítani a megadott porton, ha foglalt, keresünk újat
    while True:
        try:
            httpd = ThreadedHTTPServer(server_address, SynapseRequestHandler)
            break
        except OSError:
            if is_hosted:
                # Ha felhőben vagyunk és a megadott port foglalt, ne próbálkozzunk ciklusban
                print(f"[SZERVER] Hiba: A felhő által megadott {port}-es port nem elérhető!")
                sys.exit(1)
            print(f"[SZERVER] A {port}-es port foglalt, próbálkozás a {port+1}-es porttal...")
            port += 1
            server_address = ("", port)
            
    print(f"\n=======================================================")
    print(f"  SYNAPSE SZERVER ELINDULT!")
    print(f"  Elérhetőség: http://localhost:{port}")
    print(f"  Adatbázis: {DB_PATH}")
    print(f"  Futtatás leállítása: Nyomd meg a Ctrl+C-t vagy állítsd le Geanyben.")
    print(f"=======================================================\n")

    # Automatikus böngésző megnyitás (csak helyi futtatáskor, felhőben nincs grafikus felület)
    if not is_hosted:
        webbrowser.open(f"http://localhost:{port}")
    
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n[SZERVER] Leállítás folyamatban...")
        httpd.server_close()
        print("[SZERVER] Leállítva.")

if __name__ == "__main__":
    run()
