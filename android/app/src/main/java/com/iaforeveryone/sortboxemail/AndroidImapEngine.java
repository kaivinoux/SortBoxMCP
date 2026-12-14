package com.iaforeveryone.sortboxemail;

import android.content.ContentValues;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.sun.mail.imap.IMAPFolder;
import com.sun.mail.imap.IMAPStore;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Properties;
import java.util.Set;
import java.util.TimeZone;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.activation.DataHandler;
import javax.mail.Address;
import javax.mail.FetchProfile;
import javax.mail.Flags;
import javax.mail.Folder;
import javax.mail.Message;
import javax.mail.MessagingException;
import javax.mail.Multipart;
import javax.mail.Part;
import javax.mail.Session;
import javax.mail.Store;
import javax.mail.Transport;
import javax.mail.UIDFolder;
import javax.mail.internet.InternetAddress;
import javax.mail.internet.MimeBodyPart;
import javax.mail.internet.MimeMessage;
import javax.mail.internet.MimeMultipart;
import javax.mail.internet.MimeUtility;
import javax.mail.search.FromStringTerm;
import javax.mail.search.HeaderTerm;
import javax.mail.util.ByteArrayDataSource;

public class AndroidImapEngine {
    public interface SyncProgressListener {
        void onProgress(JSObject event);
    }

    private static final Set<String> TRASH_ALIASES = new HashSet<>(Arrays.asList(
        "__trash__", "trash", "corbeille", "inbox/trash", "inbox.trash",
        "inbox/corbeille", "inbox.corbeille", "[gmail]/trash", "[gmail]/corbeille",
        "deleted", "deleted items", "deleted messages", "éléments supprimés", "elements supprimes"
    ));

    private static final Set<String> JUNK_ALIASES = new HashSet<>(Arrays.asList(
        "__junk__", "spam", "junk", "junk e-mail", "junk email",
        "inbox/spam", "inbox.spam", "inbox/junk", "inbox.junk",
        "[gmail]/spam", "courrier indésirable", "courrier indesirable", "indesirables", "indésirables"
    ));

    private static final Set<String> ARCHIVE_ALIASES = new HashSet<>(Arrays.asList(
        "__archive__", "archive", "archives", "inbox/archive", "inbox.archive",
        "inbox/archives", "inbox.archives", "[gmail]/tous les messages", "[gmail]/all mail"
    ));

    private static final Pattern UNSUB_BRACKET_PATTERN = Pattern.compile("<([^>]+)>");
    private static final Pattern ANCHOR_PATTERN = Pattern.compile(
        "<a\\b[^>]*\\bhref\\s*=\\s*[\"']([^\"']+)[\"'][^>]*>([\\s\\S]*?)</a>",
        Pattern.CASE_INSENSITIVE
    );
    private static final Pattern BARE_URL_PATTERN = Pattern.compile(
        "(https?://[^\\s<>\"')]+)",
        Pattern.CASE_INSENSITIVE
    );
    private static final Pattern UNSUB_KEYWORDS = Pattern.compile(
        "d[eé]sabonn|d[eé]sinscri|unsubscribe|opt[-_]?out|stop\\s+receiving|ne\\s+plus\\s+recevoir|pr[eé]f[eé]rences|manage\\s+preferences",
        Pattern.CASE_INSENSITIVE
    );
    private static final Pattern UNSUB_URL_HINT = Pattern.compile(
        "unsub|opt[-_]?out|desabonn|desinscri|remove|preferences|list-manage",
        Pattern.CASE_INSENSITIVE
    );

    public static class UnsubscribeInfo {
        public boolean hasUnsubscribe;
        public String unsubscribeUrl;
        public String unsubscribeMailto;
        public boolean unsubscribeOneClick;
        public boolean fromBody;
    }

    public static String sanitizeHttpUrl(String raw) {
        if (raw == null) return null;
        String cleaned = raw.replace("&amp;", "&").replace("&AMP;", "&").trim();
        if (cleaned.isEmpty()) return null;
        try {
            URL u = new URL(cleaned);
            String proto = u.getProtocol().toLowerCase(Locale.US);
            if (!"https".equals(proto) && !"http".equals(proto)) return null;
            return u.toString();
        } catch (Exception e) {
            return null;
        }
    }

    public static String sanitizeMailto(String raw) {
        if (raw == null) return null;
        String cleaned = raw.replaceAll("[\\r\\n\\0]", "").trim();
        if (cleaned.length() <= 7 || !cleaned.regionMatches(true, 0, "mailto:", 0, 7)) return null;
        String target = cleaned.substring(7);
        if (!target.contains("@") || target.length() > 500) return null;
        return "mailto:" + target;
    }

    public static UnsubscribeInfo parseListUnsubscribeHeaders(String unsubRaw, String postRaw) {
        UnsubscribeInfo info = new UnsubscribeInfo();
        String value = unsubRaw == null ? "" : unsubRaw.trim();
        if (value.isEmpty()) return info;
        info.hasUnsubscribe = true;

        List<String> candidates = new ArrayList<>();
        Matcher bm = UNSUB_BRACKET_PATTERN.matcher(value);
        while (bm.find()) {
            candidates.add(bm.group(1).trim());
        }
        if (candidates.isEmpty()) {
            for (String p : value.split(",")) {
                candidates.add(p.trim());
            }
        }
        for (String c : candidates) {
            if (info.unsubscribeUrl == null) {
                String http = sanitizeHttpUrl(c);
                if (http != null) {
                    info.unsubscribeUrl = http;
                    continue;
                }
            }
            if (info.unsubscribeMailto == null) {
                String mailto = sanitizeMailto(c);
                if (mailto != null) {
                    info.unsubscribeMailto = mailto;
                }
            }
        }
        String postVal = postRaw == null ? "" : postRaw.toLowerCase(Locale.US);
        boolean oneClickHeader = postVal.contains("list-unsubscribe=one-click") ||
            Pattern.compile("list-unsubscribe\\s*=\\s*one-click", Pattern.CASE_INSENSITIVE).matcher(postVal).find();
        info.unsubscribeOneClick = info.unsubscribeUrl != null && info.unsubscribeUrl.startsWith("https://") && oneClickHeader;
        return info;
    }

    public static class UnsubscribeCandidate {
        public long uid;
        public UnsubscribeInfo info;
        public String dateIso;
    }

    public static class HttpProbeResult {
        public boolean reachable;
        public int statusCode;
        public String finalUrl;
        public String outcome;
        public String reason;
    }

    public static class HttpJsonResult {
        public int statusCode;
        public String body;
        public String retryAfter;
    }

    private static final Pattern ALREADY_UNSUB_RE = Pattern.compile(
        "d[eé]j[aà]\\s+(?:d[eé]sinscri|d[eé]sabonn|retir[eé])|vous\\s+n['’][eê]tes\\s+(?:plus|pas)\\s+abonn[eé]|already\\s+(?:unsubscribed|opted\\s*out|removed)|you\\s+are\\s+no\\s+longer\\s+subscribed|ne\\s+recevez\\s+d[eé]j[aà]\\s+plus",
        Pattern.CASE_INSENSITIVE
    );
    private static final Pattern EXPIRED_PAGE_RE = Pattern.compile(
        "lien\\s+(?:a\\s+|est\\s+)?expir[eé]|link\\s+(?:has\\s+|is\\s+)?expired|token\\s+(?:invalide|expir[eé]|introuvable|not\\s+found)|invalid\\s+(?:or\\s+expired\\s+)?(?:link|token)|page\\s+(?:introuvable|n['’]existe\\s+plus|n['’]existe\\s+pas|not\\s+found)|error\\s*404|\\b404\\s+not\\s+found\\b",
        Pattern.CASE_INSENSITIVE
    );
    private static final Pattern HAS_FORM_PROMPT_RE = Pattern.compile(
        "<form\\b|<input[^>]+type\\s*=\\s*[\"']?(?:submit|checkbox|radio|email)|confirmer\\s+(?:votre|la)\\s+d[eé]s|veuillez\\s+confirmer|cliquez\\s+(?:ici\\s+)?pour\\s+(?:vous\\s+d[eé]s|confirmer)|confirm\\s+(?:your\\s+)?unsub|click\\s+(?:below\\s+)?to\\s+(?:confirm|unsubscribe)|g[eé]rer\\s+(?:vos|mes)\\s+pr[eé]f[eé]rences|update\\s+(?:your\\s+)?preferences",
        Pattern.CASE_INSENSITIVE
    );
    private static final Pattern CONFIRMED_UNSUB_RE = Pattern.compile(
        "vous\\s+[eê]tes\\s+(?:maintenant\\s+|bien\\s+|officiellement\\s+)?d[eé]s(?:inscri|abonn)|votre\\s+d[eé]s(?:inscription|abonnement)\\s+(?:a\\s+[eé]t[eé]\\s+|est\\s+)?(?:confirm[eé]|enregistr[eé]|prise?\\s+en\\s+compte|effectu[eé]|valid[eé])|vous\\s+ne\\s+recevrez\\s+plus|successfully\\s+unsubscribed|you\\s+have\\s+been\\s+unsubscribed|unsubscribed\\s+successfully|opt[- ]?out\\s+(?:confirmed|complete|successful)",
        Pattern.CASE_INSENSITIVE
    );

    public static HttpProbeResult probeHttp(String urlStr, String method) {
        HttpProbeResult res = new HttpProbeResult();
        res.finalUrl = urlStr;
        if (urlStr == null || (!urlStr.startsWith("https://") && !urlStr.startsWith("http://"))) {
            res.outcome = "error";
            res.reason = "URL invalide";
            return res;
        }
        String currentUrl = urlStr;
        String activeMethod = "POST".equals(method) ? "POST" : "GET";
        for (int hop = 0; hop < 6; hop++) {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(currentUrl);
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod(activeMethod);
                conn.setConnectTimeout(10_000);
                conn.setReadTimeout(10_000);
                conn.setInstanceFollowRedirects(false);
                conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14) SortBoxEmail/0.2");
                conn.setRequestProperty("Accept", "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8");
                if ("POST".equals(activeMethod)) {
                    conn.setDoOutput(true);
                    conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
                    byte[] payload = "List-Unsubscribe=One-Click".getBytes(StandardCharsets.UTF_8);
                    conn.setRequestProperty("Content-Length", String.valueOf(payload.length));
                    try (OutputStream os = conn.getOutputStream()) {
                        os.write(payload);
                    }
                }
                int code = conn.getResponseCode();
                if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                    String loc = conn.getHeaderField("Location");
                    if (loc != null && !loc.trim().isEmpty()) {
                        URL next = new URL(url, loc.trim());
                        String nextProto = next.getProtocol().toLowerCase(Locale.US);
                        if ("https".equals(nextProto) || "http".equals(nextProto)) {
                            currentUrl = next.toString();
                            if (code == 301 || code == 302 || code == 303) {
                                activeMethod = "GET";
                            }
                            continue;
                        }
                    }
                }

                res.reachable = true;
                res.statusCode = code;
                res.finalUrl = currentUrl;
                String body = readLimitedBody(code >= 400 ? conn.getErrorStream() : conn.getInputStream(), 128 * 1024);
                classifyHttpResponse(res, code, body);
                return res;
            } catch (Exception e) {
                res.reachable = false;
                res.outcome = "expired";
                res.reason = e.getMessage() != null && e.getMessage().toLowerCase(Locale.US).contains("unable to resolve host")
                    ? "Domaine injoignable ou expiré"
                    : (e.getMessage() != null ? e.getMessage() : "Connexion impossible");
                return res;
            } finally {
                if (conn != null) conn.disconnect();
            }
        }
        res.outcome = "error";
        res.reason = "Trop de redirections HTTP.";
        return res;
    }

    public static HttpJsonResult fetchAllowedJson(String urlStr) throws Exception {
        URL url = new URL(urlStr);
        if (!"https".equalsIgnoreCase(url.getProtocol()) || !"api.xposedornot.com".equalsIgnoreCase(url.getHost())) {
            throw new IllegalArgumentException("Host HTTPS non autorisé.");
        }
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(12_000);
            conn.setReadTimeout(12_000);
            conn.setInstanceFollowRedirects(false);
            conn.setRequestProperty("Accept", "application/json");
            conn.setRequestProperty("User-Agent", "SortBoxEmail/0.2");

            int code = conn.getResponseCode();
            HttpJsonResult res = new HttpJsonResult();
            res.statusCode = code;
            res.retryAfter = conn.getHeaderField("Retry-After");
            res.body = readLimitedBody(code >= 400 ? conn.getErrorStream() : conn.getInputStream(), 512 * 1024);
            return res;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static String readLimitedBody(InputStream is, int maxBytes) {
        if (is == null) return "";
        try (InputStream in = is; ByteArrayOutputStream baos = new ByteArrayOutputStream()) {
            byte[] buf = new byte[4096];
            int total = 0;
            int n;
            while (total < maxBytes && (n = in.read(buf, 0, Math.min(buf.length, maxBytes - total))) != -1) {
                baos.write(buf, 0, n);
                total += n;
            }
            return baos.toString(StandardCharsets.UTF_8.name());
        } catch (Exception e) {
            return "";
        }
    }

    private static void classifyHttpResponse(HttpProbeResult res, int statusCode, String rawBody) {
        if (statusCode == 404 || statusCode == 410) {
            res.outcome = "expired";
            res.reason = "Lien expiré ou introuvable (HTTP " + statusCode + ").";
            return;
        }
        if (statusCode >= 500) {
            res.outcome = "error";
            res.reason = "Erreur temporaire du serveur expéditeur (HTTP " + statusCode + ").";
            return;
        }
        String cleaned = rawBody
            .replaceAll("(?is)<script[^>]*>[\\s\\S]*?</script>", " ")
            .replaceAll("(?is)<style[^>]*>[\\s\\S]*?</style>", " ");
        String visible = cleaned.replaceAll("<[^>]+>", " ").replaceAll("\\s+", " ").trim();

        if (statusCode == 401 || statusCode == 403 || statusCode == 405 || statusCode == 429) {
            if (EXPIRED_PAGE_RE.matcher(visible).find()) {
                res.outcome = "expired";
                res.reason = "Ce lien semble expiré (HTTP " + statusCode + ").";
            } else {
                res.outcome = "needs_manual";
                res.reason = "Accès protégé (HTTP " + statusCode + ") — ouvre la page dans le navigateur.";
            }
            return;
        }

        if (ALREADY_UNSUB_RE.matcher(visible).find()) {
            res.outcome = "already_unsubscribed";
            res.reason = "Vérifié : le site indique que tu es déjà désinscrit.";
            return;
        }
        if (EXPIRED_PAGE_RE.matcher(visible).find()) {
            res.outcome = "expired";
            res.reason = "La page retournée indique que le lien est expiré ou introuvable.";
            return;
        }
        if (CONFIRMED_UNSUB_RE.matcher(visible).find() && !HAS_FORM_PROMPT_RE.matcher(cleaned).find()) {
            res.outcome = "confirmed";
            res.reason = "Désinscription vérifiée et confirmée par la réponse du site.";
            return;
        }
        res.outcome = "needs_manual";
        res.reason = "Page active vérifiée — confirmation requise dans le navigateur.";
    }

    private static void extractBodyText(Part part, StringBuilder out, int maxChars) {
        if (part == null || out.length() >= maxChars) return;
        try {
            Object content = part.getContent();
            if (content instanceof String) {
                String str = (String) content;
                int remain = maxChars - out.length();
                if (str.length() > remain) str = str.substring(0, remain);
                out.append(str).append("\n");
            } else if (content instanceof Multipart) {
                Multipart mp = (Multipart) content;
                for (int i = 0; i < mp.getCount() && out.length() < maxChars; i++) {
                    extractBodyText(mp.getBodyPart(i), out, maxChars);
                }
            }
        } catch (Exception ignored) {}
    }

    private static UnsubscribeInfo extractFromBody(String body) {
        UnsubscribeInfo info = new UnsubscribeInfo();
        if (body == null || body.isEmpty()) return info;

        String bestUrl = null;
        int bestScore = -1;
        String mailtoFallback = null;

        Matcher am = ANCHOR_PATTERN.matcher(body);
        while (am.find()) {
            String rawHref = am.group(1);
            String anchorText = am.group(2).replaceAll("<[^>]+>", " ").replaceAll("\\s+", " ").trim();
            int start = am.start();
            String context = body.substring(Math.max(0, start - 120), Math.min(body.length(), start + 220))
                .replaceAll("<[^>]+>", " ").replaceAll("\\s+", " ").trim();

            String mailto = sanitizeMailto(rawHref);
            if (mailto != null && mailtoFallback == null &&
                (UNSUB_KEYWORDS.matcher(anchorText).find() || UNSUB_KEYWORDS.matcher(context).find())) {
                mailtoFallback = mailto;
                continue;
            }
            String url = sanitizeHttpUrl(rawHref);
            if (url == null) continue;

            int score = 0;
            if (UNSUB_KEYWORDS.matcher(anchorText).find()) score += 10;
            if (UNSUB_URL_HINT.matcher(url).find()) score += 6;
            if (UNSUB_KEYWORDS.matcher(context).find()) score += 3;
            if (url.startsWith("https://")) score += 1;

            if (score >= 6 && score > bestScore) {
                bestScore = score;
                bestUrl = url;
            }
        }

        if (bestUrl == null) {
            Matcher bm = BARE_URL_PATTERN.matcher(body);
            while (bm.find()) {
                int start = bm.start();
                String context = body.substring(Math.max(0, start - 120), Math.min(body.length(), start + 80));
                String url = sanitizeHttpUrl(bm.group(1));
                if (url == null) continue;
                if (UNSUB_KEYWORDS.matcher(context).find() || UNSUB_URL_HINT.matcher(url).find()) {
                    bestUrl = url;
                    break;
                }
            }
        }

        info.unsubscribeUrl = bestUrl;
        info.unsubscribeMailto = mailtoFallback;
        info.hasUnsubscribe = bestUrl != null || mailtoFallback != null;
        info.fromBody = info.hasUnsubscribe;
        return info;
    }

    private IMAPStore openStore(
        String host,
        int port,
        boolean secure,
        String email,
        String secret,
        boolean isOAuth
    ) throws MessagingException {
        Properties props = new Properties();
        String proto = secure ? "imaps" : "imap";
        props.put("mail.store.protocol", proto);
        props.put("mail." + proto + ".host", host);
        props.put("mail." + proto + ".port", String.valueOf(port));
        props.put("mail." + proto + ".connectiontimeout", "20000");
        props.put("mail." + proto + ".timeout", "35000");
        props.put("mail." + proto + ".ssl.enable", String.valueOf(secure));
        if (!secure) {
            props.put("mail.imap.starttls.enable", "true");
        }
        if (isOAuth) {
            props.put("mail." + proto + ".auth.mechanisms", "XOAUTH2");
        }
        Session session = Session.getInstance(props);
        Store store = session.getStore(proto);
        store.connect(host, port, email, secret);
        return (IMAPStore) store;
    }

    public JSObject testConnection(
        String host,
        int port,
        boolean secure,
        String email,
        String secret,
        boolean isOAuth
    ) throws Exception {
        IMAPStore store = openStore(host, port, secure, email, secret, isOAuth);
        try {
            Folder[] list = store.getDefaultFolder().list("*");
            JSArray folders = new JSArray();
            for (Folder f : list) {
                folders.put(f.getFullName());
            }
            JSObject res = new JSObject();
            res.put("ok", true);
            res.put("folderCount", list.length);
            res.put("folders", folders);
            return res;
        } finally {
            try { store.close(); } catch (Exception ignored) {}
        }
    }

    private String findSpecialAttr(IMAPFolder f) {
        try {
            String[] attrs = f.getAttributes();
            if (attrs == null) return null;
            for (String a : attrs) {
                if ("\\Trash".equalsIgnoreCase(a)) return "\\Trash";
                if ("\\Junk".equalsIgnoreCase(a)) return "\\Junk";
                if ("\\Sent".equalsIgnoreCase(a)) return "\\Sent";
                if ("\\Drafts".equalsIgnoreCase(a)) return "\\Drafts";
                if ("\\Archive".equalsIgnoreCase(a)) return "\\Archive";
                if ("\\All".equalsIgnoreCase(a)) return "\\All";
            }
        } catch (Exception ignored) {}
        return null;
    }

    private boolean isNoselect(IMAPFolder f) {
        try {
            String[] attrs = f.getAttributes();
            if (attrs == null) return false;
            for (String a : attrs) {
                if ("\\Noselect".equalsIgnoreCase(a)) return true;
            }
        } catch (Exception ignored) {}
        return false;
    }

    public JSObject syncAccount(
        AndroidMailDatabase db,
        JSObject account,
        String secret,
        String folderPath,
        int limit,
        SyncProgressListener listener
    ) throws Exception {
        String accountId = account.getString("id");
        String email = account.getString("email");
        String host = account.getString("imapHost");
        int port = account.getInt("imapPort");
        boolean secure = account.getBoolean("imapSecure");
        boolean isOAuth = !"imap_password".equals(account.getString("authMode"));
        String targetFolder = (folderPath == null || folderPath.isEmpty()) ? "INBOX" : folderPath;

        db.updateAccountSyncStatus(accountId, "syncing", null);
        emitSync(listener, accountId, targetFolder, 0, 0, "connecting", "Connexion à " + host + "...");

        IMAPStore store = null;
        try {
            store = openStore(host, port, secure, email, secret, isOAuth);
            Folder[] allFolders = store.getDefaultFolder().list("*");
            List<JSObject> folderModels = new ArrayList<>();
            JSArray folderJs = new JSArray();

            for (Folder f : allFolders) {
                if (!(f instanceof IMAPFolder)) continue;
                IMAPFolder imapF = (IMAPFolder) f;
                if (isNoselect(imapF)) continue;
                String special = findSpecialAttr(imapF);
                int totalCount = 0;
                int unseenCount = 0;
                try {
                    totalCount = f.getMessageCount();
                    unseenCount = f.getUnreadMessageCount();
                } catch (Exception ignored) {}

                JSObject fm = new JSObject();
                fm.put("accountId", accountId);
                fm.put("rawPath", f.getFullName());
                fm.put("name", f.getFullName());
                fm.put("delimiter", String.valueOf(f.getSeparator()));
                fm.put("specialUse", special == null ? org.json.JSONObject.NULL : special);
                fm.put("totalMessages", totalCount);
                fm.put("unseenMessages", unseenCount);
                folderModels.add(fm);
                folderJs.put(fm);
            }
            db.replaceFolders(accountId, folderModels);

            IMAPFolder target = (IMAPFolder) store.getFolder(targetFolder);
            if (!target.exists()) {
                throw new IllegalStateException("Dossier introuvable : " + targetFolder);
            }
            target.open(Folder.READ_ONLY);

            int totalInFolder = 0;
            int newlyFetched = 0;

            try {
                Message[] allMsgs = target.getMessages();
                totalInFolder = allMsgs.length;
                if (allMsgs.length > 0) {
                    FetchProfile uidFp = new FetchProfile();
                    uidFp.add(UIDFolder.FetchProfileItem.UID);
                    target.fetch(allMsgs, uidFp);
                }

                // Process newest first
                List<Message> ordered = new ArrayList<>(Arrays.asList(allMsgs));
                Collections.reverse(ordered);
                if (limit > 0 && ordered.size() > limit) {
                    ordered = ordered.subList(0, limit);
                }

                Set<Long> cached = db.getCachedUids(accountId, targetFolder);
                List<Message> pending = new ArrayList<>();
                for (Message m : ordered) {
                    long uid = target.getUID(m);
                    if (uid > 0 && !cached.contains(uid)) {
                        pending.add(m);
                    }
                }

                int totalTarget = ordered.size();
                int alreadyDone = totalTarget - pending.size();
                emitSync(
                    listener,
                    accountId,
                    targetFolder,
                    alreadyDone,
                    totalTarget,
                    "syncing",
                    pending.isEmpty() ? "Cache déjà à jour." : "Récupération de " + pending.size() + " en-têtes..."
                );

                FetchProfile headerFp = new FetchProfile();
                headerFp.add(FetchProfile.Item.ENVELOPE);
                headerFp.add(FetchProfile.Item.FLAGS);
                headerFp.add(FetchProfile.Item.SIZE);
                headerFp.add("List-Unsubscribe");
                headerFp.add("List-Unsubscribe-Post");
                headerFp.add("Message-ID");

                SimpleDateFormat isoFmt = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
                isoFmt.setTimeZone(TimeZone.getTimeZone("UTC"));

                int batchSize = 120;
                for (int i = 0; i < pending.size(); i += batchSize) {
                    List<Message> batch = pending.subList(i, Math.min(pending.size(), i + batchSize));
                    Message[] batchArr = batch.toArray(new Message[0]);
                    target.fetch(batchArr, headerFp);

                    List<ContentValues> rows = new ArrayList<>();
                    for (Message m : batchArr) {
                        long uid = target.getUID(m);
                        if (uid <= 0) continue;

                        String fromRaw = "";
                        String fromName = "";
                        String fromAddr = "";
                        try {
                            Address[] froms = m.getFrom();
                            if (froms != null && froms.length > 0) {
                                if (froms[0] instanceof InternetAddress) {
                                    InternetAddress ia = (InternetAddress) froms[0];
                                    fromAddr = ia.getAddress() != null ? ia.getAddress().trim().toLowerCase(Locale.US) : "";
                                    fromName = ia.getPersonal() != null ? ia.getPersonal().trim() : "";
                                    fromRaw = !fromName.isEmpty() && !fromAddr.isEmpty()
                                        ? fromName + " <" + fromAddr + ">"
                                        : (!fromAddr.isEmpty() ? fromAddr : fromName);
                                } else {
                                    fromRaw = froms[0].toString();
                                    fromAddr = fromRaw.trim().toLowerCase(Locale.US);
                                }
                            }
                        } catch (Exception ignored) {}

                        int atIdx = fromAddr.indexOf('@');
                        String domain = atIdx >= 0 ? fromAddr.substring(atIdx + 1) : "";
                        String subject = "";
                        try {
                            subject = m.getSubject() != null ? m.getSubject().trim() : "(Sans objet)";
                        } catch (Exception e) {
                            subject = "(Sans objet)";
                        }

                        String messageId = "";
                        try {
                            String[] mids = m.getHeader("Message-ID");
                            if (mids != null && mids.length > 0 && mids[0] != null) {
                                messageId = mids[0].trim();
                            }
                        } catch (Exception ignored) {}

                        UnsubscribeInfo unsub = new UnsubscribeInfo();
                        try {
                            String[] unsubs = m.getHeader("List-Unsubscribe");
                            String[] unsubPosts = m.getHeader("List-Unsubscribe-Post");
                            String unsubVal = (unsubs != null && unsubs.length > 0) ? unsubs[0] : null;
                            String postVal = (unsubPosts != null && unsubPosts.length > 0) ? unsubPosts[0] : null;
                            unsub = parseListUnsubscribeHeaders(unsubVal, postVal);
                        } catch (Exception ignored) {}

                        Date dt = null;
                        try {
                            dt = m.getSentDate() != null ? m.getSentDate() : m.getReceivedDate();
                        } catch (Exception ignored) {}
                        long dateTs = dt != null ? dt.getTime() : 0L;
                        String dateIso = dt != null ? isoFmt.format(dt) : "";

                        boolean seen = false;
                        boolean flagged = false;
                        try {
                            seen = m.isSet(Flags.Flag.SEEN);
                            flagged = m.isSet(Flags.Flag.FLAGGED);
                        } catch (Exception ignored) {}

                        int sizeBytes = 0;
                        try { sizeBytes = Math.max(0, m.getSize()); } catch (Exception ignored) {}

                        String toRaw = formatAddressArray(m.getRecipients(Message.RecipientType.TO));
                        if (toRaw.isEmpty()) toRaw = email;

                        ContentValues cv = new ContentValues();
                        cv.put("account_id", accountId);
                        cv.put("folder_path", targetFolder);
                        cv.put("uid", uid);
                        cv.put("message_id", messageId);
                        cv.put("from_raw", fromRaw);
                        cv.put("from_name", fromName);
                        cv.put("from_addr", fromAddr);
                        cv.put("domain", domain);
                        cv.put("to_raw", toRaw);
                        cv.put("subject", subject);
                        cv.put("date_iso", dateIso);
                        cv.put("date_ts", dateTs);
                        cv.put("size_bytes", sizeBytes);
                        cv.put("seen", seen ? 1 : 0);
                        cv.put("flagged", flagged ? 1 : 0);
                        cv.put("has_unsubscribe", unsub.hasUnsubscribe ? 1 : 0);
                        if (unsub.unsubscribeUrl != null) cv.put("unsubscribe_url", unsub.unsubscribeUrl);
                        else cv.putNull("unsubscribe_url");
                        if (unsub.unsubscribeMailto != null) cv.put("unsubscribe_mailto", unsub.unsubscribeMailto);
                        else cv.putNull("unsubscribe_mailto");
                        cv.put("unsubscribe_one_click", unsub.unsubscribeOneClick ? 1 : 0);
                        rows.add(cv);
                    }

                    if (!rows.isEmpty()) {
                        db.upsertEmails(rows);
                        newlyFetched += rows.size();
                    }

                    int progressCount = Math.min(totalTarget, alreadyDone + i + batch.size());
                    emitSync(listener, accountId, targetFolder, progressCount, totalTarget, "syncing", null);
                }
            } finally {
                try { target.close(false); } catch (Exception ignored) {}
            }

            db.updateAccountSyncStatus(accountId, "ok", null);
            emitSync(listener, accountId, targetFolder, totalInFolder, totalInFolder, "done", "Audit terminé.");

            JSObject out = new JSObject();
            out.put("folders", folderJs);
            out.put("newlyFetched", newlyFetched);
            out.put("totalInFolder", totalInFolder);
            return out;
        } catch (Exception e) {
            db.updateAccountSyncStatus(accountId, "error", e.getMessage());
            emitSync(listener, accountId, targetFolder, 0, 0, "error", e.getMessage());
            throw e;
        } finally {
            if (store != null) {
                try { store.close(); } catch (Exception ignored) {}
            }
        }
    }

    private IMAPFolder resolveDestinationFolder(IMAPStore store, String destFolder) throws MessagingException {
        Folder[] listed = store.getDefaultFolder().list("*");
        List<IMAPFolder> imapFolders = new ArrayList<>();
        boolean isGmail = false;
        boolean systemInboxRooted = false;
        char delim = '/';

        for (Folder f : listed) {
            if (f instanceof IMAPFolder) {
                IMAPFolder imf = (IMAPFolder) f;
                imapFolders.add(imf);
                String p = f.getFullName();
                if (p.toLowerCase(Locale.US).startsWith("[gmail]")) isGmail = true;
                String attr = findSpecialAttr(imf);
                if (("\\Trash".equals(attr) || "\\Sent".equals(attr) || "\\Drafts".equals(attr)) &&
                    (p.toUpperCase(Locale.US).startsWith("INBOX/") || p.toUpperCase(Locale.US).startsWith("INBOX."))) {
                    systemInboxRooted = true;
                }
                if (delim == '/' && f.getSeparator() != 0) delim = f.getSeparator();
            }
        }

        String lowerDest = destFolder == null ? "" : destFolder.trim().toLowerCase(Locale.US);
        if (TRASH_ALIASES.contains(lowerDest)) {
            IMAPFolder f = findSpecialOrByNames(imapFolders, "\\Trash", Arrays.asList(
                "[gmail]/corbeille", "[gmail]/trash", "corbeille", "trash", "deleted",
                "deleted items", "deleted messages", "éléments supprimés", "inbox/trash", "inbox.trash"
            ));
            if (f != null) return f;
            return createFolderIfMissing(store, systemInboxRooted ? "INBOX" + delim + "Trash" : "Trash");
        }
        if (JUNK_ALIASES.contains(lowerDest)) {
            IMAPFolder f = findSpecialOrByNames(imapFolders, "\\Junk", Arrays.asList(
                "[gmail]/spam", "spam", "junk", "junk email", "courrier indésirable", "inbox/spam", "inbox.spam"
            ));
            if (f != null) return f;
            return createFolderIfMissing(store, "Spam");
        }
        if (ARCHIVE_ALIASES.contains(lowerDest)) {
            IMAPFolder f = findSpecialOrByNames(imapFolders, "\\Archive", Arrays.asList(
                "[gmail]/tous les messages", "[gmail]/all mail", "archive", "archives", "inbox/archive", "inbox.archive"
            ));
            if (f != null) return f;
            return createFolderIfMissing(store, "Archives");
        }

        for (IMAPFolder f : imapFolders) {
            if (f.getFullName().equalsIgnoreCase(destFolder.trim())) {
                return f;
            }
        }

        String normalized = destFolder.trim();
        if ((isGmail || !systemInboxRooted) &&
            (normalized.toUpperCase(Locale.US).startsWith("INBOX/") || normalized.toUpperCase(Locale.US).startsWith("INBOX."))) {
            normalized = normalized.substring(6);
        } else if (!isGmail && systemInboxRooted &&
            !normalized.toUpperCase(Locale.US).startsWith("INBOX/") &&
            !normalized.toUpperCase(Locale.US).startsWith("INBOX.")) {
            normalized = "INBOX" + delim + normalized;
        }

        for (IMAPFolder f : imapFolders) {
            if (f.getFullName().equalsIgnoreCase(normalized)) {
                return f;
            }
        }

        if (delim != '/') {
            normalized = normalized.replace('/', delim);
        }
        return createFolderIfMissing(store, normalized);
    }

    private IMAPFolder findSpecialOrByNames(
        List<IMAPFolder> folders,
        String specialAttr,
        List<String> fallbackNames
    ) {
        for (IMAPFolder f : folders) {
            if (specialAttr.equals(findSpecialAttr(f))) return f;
        }
        for (String name : fallbackNames) {
            for (IMAPFolder f : folders) {
                if (f.getFullName().equalsIgnoreCase(name)) return f;
            }
        }
        return null;
    }

    private IMAPFolder createFolderIfMissing(IMAPStore store, String fullPath) throws MessagingException {
        IMAPFolder target = (IMAPFolder) store.getFolder(fullPath);
        if (!target.exists()) {
            target.create(Folder.HOLDS_MESSAGES);
            target.setSubscribed(true);
        }
        return target;
    }

    public String moveUidsInWaves(
        JSObject account,
        String secret,
        String sourceFolder,
        String destFolder,
        List<Long> uids,
        int batchSize,
        int delayMs
    ) throws Exception {
        if (uids.isEmpty()) return destFolder;
        String email = account.getString("email");
        String host = account.getString("imapHost");
        int port = account.getInt("imapPort");
        boolean secure = account.getBoolean("imapSecure");
        boolean isOAuth = !"imap_password".equals(account.getString("authMode"));

        IMAPStore store = openStore(host, port, secure, email, secret, isOAuth);
        try {
            IMAPFolder dest = resolveDestinationFolder(store, destFolder);
            String resolvedDest = dest.getFullName();
            if (resolvedDest.equalsIgnoreCase(sourceFolder)) {
                return resolvedDest;
            }

            IMAPFolder src = (IMAPFolder) store.getFolder(sourceFolder);
            src.open(Folder.READ_WRITE);
            try {
                int safeBatch = Math.max(10, Math.min(batchSize > 0 ? batchSize : 100, 200));
                for (int i = 0; i < uids.size(); i += safeBatch) {
                    List<Long> sub = uids.subList(i, Math.min(uids.size(), i + safeBatch));
                    long[] arr = new long[sub.size()];
                    for (int j = 0; j < sub.size(); j++) arr[j] = sub.get(j);
                    Message[] rawMsgs = src.getMessagesByUID(arr);
                    List<Message> valid = new ArrayList<>();
                    for (Message m : rawMsgs) {
                        if (m != null) valid.add(m);
                    }
                    if (!valid.isEmpty()) {
                        Message[] validArr = valid.toArray(new Message[0]);
                        try {
                            src.moveMessages(validArr, dest);
                        } catch (MessagingException moveErr) {
                            src.copyMessages(validArr, dest);
                            src.setFlags(validArr, new Flags(Flags.Flag.DELETED), true);
                            src.expunge();
                        }
                    }
                    if (delayMs > 0 && i + safeBatch < uids.size()) {
                        Thread.sleep(delayMs);
                    }
                }
            } finally {
                try { src.close(true); } catch (Exception ignored) {}
            }
            return resolvedDest;
        } finally {
            try { store.close(); } catch (Exception ignored) {}
        }
    }

    public int undoMoveByMessageIds(
        JSObject account,
        String secret,
        String sourceFolder,
        String destFolder,
        List<String> messageIds
    ) throws Exception {
        if (messageIds.isEmpty()) {
            throw new IllegalStateException("Aucun Message-ID enregistré pour annuler ce lot.");
        }
        String email = account.getString("email");
        String host = account.getString("imapHost");
        int port = account.getInt("imapPort");
        boolean secure = account.getBoolean("imapSecure");
        boolean isOAuth = !"imap_password".equals(account.getString("authMode"));

        IMAPStore store = openStore(host, port, secure, email, secret, isOAuth);
        try {
            IMAPFolder src = (IMAPFolder) store.getFolder(sourceFolder);
            IMAPFolder dest = (IMAPFolder) store.getFolder(destFolder);
            dest.open(Folder.READ_WRITE);
            int restored = 0;
            try {
                List<Message> found = new ArrayList<>();
                int maxLookup = Math.min(messageIds.size(), 150);
                for (int i = 0; i < maxLookup; i++) {
                    Message[] matched = dest.search(new HeaderTerm("Message-ID", messageIds.get(i)));
                    if (matched != null) {
                        found.addAll(Arrays.asList(matched));
                    }
                }
                if (found.isEmpty()) {
                    throw new IllegalStateException("Messages introuvables dans " + destFolder);
                }
                Message[] arr = found.toArray(new Message[0]);
                try {
                    dest.moveMessages(arr, src);
                } catch (MessagingException e) {
                    dest.copyMessages(arr, src);
                    dest.setFlags(arr, new Flags(Flags.Flag.DELETED), true);
                    dest.expunge();
                }
                restored = arr.length;
            } finally {
                try { dest.close(true); } catch (Exception ignored) {}
            }
            return restored;
        } finally {
            try { store.close(); } catch (Exception ignored) {}
        }
    }

    public List<UnsubscribeCandidate> findLatestUnsubscribeCandidates(
        JSObject account,
        String secret,
        String folderPath,
        String matchValue,
        List<Long> cachedUids,
        int limit
    ) throws Exception {
        String email = account.getString("email");
        String host = account.getString("imapHost");
        int port = account.getInt("imapPort");
        boolean secure = account.getBoolean("imapSecure");
        boolean isOAuth = !"imap_password".equals(account.getString("authMode"));
        int maxCandidates = Math.min(Math.max(limit > 0 ? limit : 5, 1), 8);

        IMAPStore store = openStore(host, port, secure, email, secret, isOAuth);
        try {
            IMAPFolder folder = (IMAPFolder) store.getFolder(folderPath);
            folder.open(Folder.READ_ONLY);
            try {
                Set<Long> mergedSet = new LinkedHashSet<>();
                if (matchValue != null && !matchValue.trim().isEmpty()) {
                    try {
                        Message[] matched = folder.search(new FromStringTerm(matchValue.trim()));
                        if (matched != null) {
                            for (Message m : matched) {
                                long uid = folder.getUID(m);
                                if (uid > 0) mergedSet.add(uid);
                            }
                        }
                    } catch (Exception ignored) {}
                }
                if (cachedUids != null) {
                    for (Long u : cachedUids) {
                        if (u != null && u > 0) mergedSet.add(u);
                    }
                }
                List<Long> sorted = new ArrayList<>(mergedSet);
                Collections.sort(sorted, Collections.reverseOrder());
                if (sorted.size() > maxCandidates) {
                    sorted = sorted.subList(0, maxCandidates);
                }

                SimpleDateFormat isoFmt = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
                isoFmt.setTimeZone(TimeZone.getTimeZone("UTC"));

                List<UnsubscribeCandidate> out = new ArrayList<>();
                for (Long uid : sorted) {
                    Message msg = folder.getMessageByUID(uid);
                    if (msg == null) continue;

                    Date dt = null;
                    try {
                        dt = msg.getSentDate() != null ? msg.getSentDate() : msg.getReceivedDate();
                    } catch (Exception ignored) {}
                    String dateIso = dt != null ? isoFmt.format(dt) : "";

                    String[] unsubs = msg.getHeader("List-Unsubscribe");
                    String[] unsubPosts = msg.getHeader("List-Unsubscribe-Post");
                    String unsubVal = (unsubs != null && unsubs.length > 0) ? unsubs[0] : null;
                    String postVal = (unsubPosts != null && unsubPosts.length > 0) ? unsubPosts[0] : null;
                    UnsubscribeInfo info = parseListUnsubscribeHeaders(unsubVal, postVal);

                    if (info.unsubscribeUrl == null && info.unsubscribeMailto == null && out.size() < 3) {
                        StringBuilder bodyBuf = new StringBuilder();
                        extractBodyText(msg, bodyBuf, 256 * 1024);
                        UnsubscribeInfo bodyInfo = extractFromBody(bodyBuf.toString());
                        bodyInfo.hasUnsubscribe = bodyInfo.hasUnsubscribe || info.hasUnsubscribe;
                        info = bodyInfo;
                    }

                    if (info.unsubscribeUrl != null || info.unsubscribeMailto != null) {
                        UnsubscribeCandidate cand = new UnsubscribeCandidate();
                        cand.uid = uid;
                        cand.info = info;
                        cand.dateIso = dateIso;
                        out.add(cand);
                    }
                }
                return out;
            } finally {
                try { folder.close(false); } catch (Exception ignored) {}
            }
        } finally {
            try { store.close(); } catch (Exception ignored) {}
        }
    }

    private void emitSync(
        SyncProgressListener listener,
        String accountId,
        String folderPath,
        int fetched,
        int total,
        String status,
        String message
    ) {
        if (listener == null) return;
        JSObject ev = new JSObject();
        ev.put("accountId", accountId);
        ev.put("folderPath", folderPath);
        ev.put("fetched", fetched);
        ev.put("total", total);
        ev.put("status", status);
        if (message != null) ev.put("message", message);
        listener.onProgress(ev);
    }

    private static String formatAddressArray(Address[] addrs) {
        if (addrs == null || addrs.length == 0) return "";
        List<String> parts = new ArrayList<>();
        for (Address a : addrs) {
            if (a instanceof InternetAddress) {
                InternetAddress ia = (InternetAddress) a;
                String addr = ia.getAddress() != null ? ia.getAddress().trim() : "";
                String name = ia.getPersonal() != null ? ia.getPersonal().trim() : "";
                if (!name.isEmpty() && !addr.isEmpty()) parts.add(name + " <" + addr + ">");
                else if (!addr.isEmpty()) parts.add(addr);
                else if (!name.isEmpty()) parts.add(name);
            } else if (a != null) {
                parts.add(a.toString());
            }
        }
        return String.join(", ", parts);
    }

    public static class AttachmentBinary {
        public String id;
        public String filename;
        public String contentType;
        public int sizeBytes;
        public String contentId;
        public byte[] bytes;
    }

    private static class ParsedBodyResult {
        final StringBuilder text = new StringBuilder();
        final StringBuilder html = new StringBuilder();
        final Map<String, String> inlineCids = new HashMap<>();
        final List<AttachmentBinary> attachments = new ArrayList<>();
    }

    private static byte[] readAllBytesLimited(InputStream is, int maxBytes) throws Exception {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int total = 0;
        int n;
        while ((n = is.read(buf)) != -1) {
            int toWrite = Math.min(n, maxBytes - total);
            if (toWrite > 0) {
                baos.write(buf, 0, toWrite);
                total += toWrite;
            }
            if (total >= maxBytes) break;
        }
        return baos.toByteArray();
    }

    private static String normalizeContentType(String rawType) {
        if (rawType == null || rawType.isEmpty()) return "application/octet-stream";
        int semi = rawType.indexOf(';');
        return (semi >= 0 ? rawType.substring(0, semi) : rawType).trim().toLowerCase(Locale.US);
    }

    private static void collectPart(Part p, ParsedBodyResult out) {
        if (p == null) return;
        try {
            if (p.isMimeType("multipart/*")) {
                Object content = p.getContent();
                if (content instanceof Multipart) {
                    Multipart mp = (Multipart) content;
                    for (int i = 0; i < mp.getCount(); i++) {
                        collectPart(mp.getBodyPart(i), out);
                    }
                    return;
                }
            }

            String disp = null;
            try { disp = p.getDisposition(); } catch (Exception ignored) {}
            String rawFilename = null;
            try { rawFilename = p.getFileName(); } catch (Exception ignored) {}
            String filename = null;
            if (rawFilename != null && !rawFilename.trim().isEmpty()) {
                try { filename = MimeUtility.decodeText(rawFilename.trim()); }
                catch (Exception e) { filename = rawFilename.trim(); }
            }
            String contentType = normalizeContentType(p.getContentType());
            String cid = null;
            try {
                String[] cids = p.getHeader("Content-ID");
                if (cids != null && cids.length > 0 && cids[0] != null) {
                    cid = cids[0].replace("<", "").replace(">", "").trim();
                }
            } catch (Exception ignored) {}

            boolean isExplicitAttachment = Part.ATTACHMENT.equalsIgnoreCase(disp);
            boolean isTextOrHtml = "text/plain".equals(contentType) || "text/html".equals(contentType);

            if (!isExplicitAttachment && filename == null && isTextOrHtml) {
                Object content = p.getContent();
                if (content instanceof String) {
                    String s = (String) content;
                    if ("text/html".equals(contentType)) {
                        if (out.html.length() < 2_000_000) out.html.append(s);
                    } else {
                        if (out.text.length() < 1_200_000) {
                            if (out.text.length() > 0) out.text.append("\n");
                            out.text.append(s);
                        }
                    }
                }
                return;
            }

            // Binary / inline image / file attachment
            byte[] data = readAllBytesLimited(p.getInputStream(), 20 * 1024 * 1024);
            if (cid != null && !cid.isEmpty() && contentType.startsWith("image/") && data.length <= 2 * 1024 * 1024 && !isExplicitAttachment) {
                String dataUri = "data:" + contentType + ";base64," + Base64.encodeToString(data, Base64.NO_WRAP);
                out.inlineCids.put(cid.toLowerCase(Locale.US), dataUri);
                return;
            }

            AttachmentBinary att = new AttachmentBinary();
            att.id = String.valueOf(out.attachments.size());
            att.filename = (filename != null && !filename.isEmpty())
                ? filename
                : ("piece-jointe-" + (out.attachments.size() + 1));
            att.contentType = contentType;
            att.sizeBytes = data.length;
            att.contentId = cid;
            att.bytes = data;
            out.attachments.add(att);
        } catch (Exception ignored) {}
    }

    private static final Pattern EXTERNAL_URL_HTML_RE = Pattern.compile(
        "(?:\\b(?:src|poster|background)\\s*=\\s*[\"']?(?:https?:)?//|\\bsrcset\\s*=[^>]*(?:https?:)?//|url\\(\\s*['\"]?(?:https?:)?//)",
        Pattern.CASE_INSENSITIVE
    );

    private static String applyInlineCids(String html, Map<String, String> cids) {
        if (html == null || html.isEmpty() || cids.isEmpty()) return html == null ? "" : html;
        String result = html;
        for (Map.Entry<String, String> entry : cids.entrySet()) {
            String escaped = Pattern.quote("cid:" + entry.getKey());
            result = result.replaceAll("(?i)" + escaped, Matcher.quoteReplacement(entry.getValue()));
        }
        return result;
    }

    public JSObject fetchMessageDetail(
        AndroidMailDatabase db,
        JSObject account,
        String secret,
        String folderPath,
        long uid,
        boolean markSeen
    ) throws Exception {
        String accountId = account.getString("id");
        JSObject cached = db.getCachedEmailBody(accountId, folderPath, uid);
        if (cached != null) {
            if (markSeen && !cached.optBoolean("seen", false)) {
                try {
                    setMessageFlags(db, account, secret, folderPath, uid, Boolean.TRUE, null);
                    cached.put("seen", true);
                } catch (Exception ignored) {}
            }
            return cached;
        }

        String email = account.getString("email");
        String host = account.getString("imapHost");
        int port = account.getInt("imapPort");
        boolean secure = account.getBoolean("imapSecure");
        boolean isOAuth = !"imap_password".equals(account.getString("authMode"));

        IMAPStore store = openStore(host, port, secure, email, secret, isOAuth);
        try {
            IMAPFolder folder = (IMAPFolder) store.getFolder(folderPath);
            folder.open(markSeen ? Folder.READ_WRITE : Folder.READ_ONLY);
            try {
                Message msg = folder.getMessageByUID(uid);
                if (msg == null) {
                    throw new IllegalStateException("Message introuvable sur le serveur IMAP.");
                }
                ParsedBodyResult parsed = new ParsedBodyResult();
                collectPart(msg, parsed);

                String htmlBody = applyInlineCids(parsed.html.toString(), parsed.inlineCids);
                boolean hasExternalImages = EXTERNAL_URL_HTML_RE.matcher(htmlBody).find();
                boolean seen = msg.isSet(Flags.Flag.SEEN);
                boolean flagged = msg.isSet(Flags.Flag.FLAGGED);
                if (markSeen && !seen) {
                    folder.setFlags(new Message[] { msg }, new Flags(Flags.Flag.SEEN), true);
                    seen = true;
                }

                JSObject header = db.getEmailHeader(accountId, folderPath, uid);
                String fromRaw = header != null ? header.optString("fromRaw", "") : formatAddressArray(msg.getFrom());
                String fromName = header != null ? header.optString("fromName", "") : "";
                String fromAddr = header != null ? header.optString("fromAddr", "") : "";
                if (fromAddr.isEmpty()) {
                    try {
                        Address[] froms = msg.getFrom();
                        if (froms != null && froms.length > 0 && froms[0] instanceof InternetAddress) {
                            InternetAddress ia = (InternetAddress) froms[0];
                            fromAddr = ia.getAddress() != null ? ia.getAddress().trim().toLowerCase(Locale.US) : "";
                            fromName = ia.getPersonal() != null ? ia.getPersonal().trim() : "";
                        }
                    } catch (Exception ignored) {}
                }
                String toRaw = header != null && !header.optString("toRaw", "").isEmpty()
                    ? header.optString("toRaw", "")
                    : formatAddressArray(msg.getRecipients(Message.RecipientType.TO));
                String ccRaw = formatAddressArray(msg.getRecipients(Message.RecipientType.CC));
                String replyToRaw = formatAddressArray(msg.getReplyTo());
                String subject = header != null ? header.optString("subject", "") : (msg.getSubject() != null ? msg.getSubject().trim() : "(Sans objet)");

                SimpleDateFormat isoFmt = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
                isoFmt.setTimeZone(TimeZone.getTimeZone("UTC"));
                Date dt = msg.getSentDate() != null ? msg.getSentDate() : msg.getReceivedDate();
                String dateIso = header != null && !header.optString("dateIso", "").isEmpty()
                    ? header.optString("dateIso", "")
                    : (dt != null ? isoFmt.format(dt) : "");
                long dateTs = header != null && header.optLong("dateTs", 0L) > 0L
                    ? header.optLong("dateTs", 0L)
                    : (dt != null ? dt.getTime() : 0L);

                String messageId = header != null ? header.optString("messageId", "") : "";
                if (messageId.isEmpty()) {
                    String[] mids = msg.getHeader("Message-ID");
                    if (mids != null && mids.length > 0 && mids[0] != null) messageId = mids[0].trim();
                }

                db.updateEmailFlags(accountId, folderPath, uid, seen, flagged);

                JSArray attArr = new JSArray();
                for (AttachmentBinary ab : parsed.attachments) {
                    JSObject ao = new JSObject();
                    ao.put("id", ab.id);
                    ao.put("filename", ab.filename);
                    ao.put("contentType", ab.contentType);
                    ao.put("sizeBytes", ab.sizeBytes);
                    ao.put("inline", false);
                    if (ab.contentId != null && !ab.contentId.isEmpty()) ao.put("contentId", ab.contentId);
                    attArr.put(ao);
                }

                JSObject detail = new JSObject();
                detail.put("accountId", accountId);
                detail.put("folderPath", folderPath);
                detail.put("uid", uid);
                detail.put("messageId", messageId);
                detail.put("fromRaw", fromRaw);
                detail.put("fromName", fromName);
                detail.put("fromAddr", fromAddr);
                detail.put("toRaw", toRaw);
                detail.put("ccRaw", ccRaw);
                detail.put("replyToRaw", replyToRaw);
                detail.put("subject", subject);
                detail.put("dateIso", dateIso);
                detail.put("dateTs", dateTs);
                detail.put("sizeBytes", header != null ? header.optLong("sizeBytes", 0L) : Math.max(0, msg.getSize()));
                detail.put("seen", seen);
                detail.put("flagged", flagged);
                detail.put("hasUnsubscribe", header != null && header.optBoolean("hasUnsubscribe", false));
                detail.put("unsubscribeUrl", (header != null && header.has("unsubscribeUrl")) ? header.get("unsubscribeUrl") : org.json.JSONObject.NULL);
                detail.put("unsubscribeMailto", (header != null && header.has("unsubscribeMailto")) ? header.get("unsubscribeMailto") : org.json.JSONObject.NULL);
                detail.put("unsubscribeOneClick", header != null && header.optBoolean("unsubscribeOneClick", false));
                detail.put("textBody", parsed.text.toString());
                detail.put("htmlBody", htmlBody);
                detail.put("hasExternalImages", hasExternalImages);
                detail.put("attachments", attArr);

                if (header != null) {
                    db.saveEmailBodyCache(detail);
                }
                return detail;
            } finally {
                try { folder.close(false); } catch (Exception ignored) {}
            }
        } finally {
            try { store.close(); } catch (Exception ignored) {}
        }
    }

    public void setMessageFlags(
        AndroidMailDatabase db,
        JSObject account,
        String secret,
        String folderPath,
        long uid,
        Boolean seen,
        Boolean flagged
    ) throws Exception {
        String email = account.getString("email");
        String host = account.getString("imapHost");
        int port = account.getInt("imapPort");
        boolean secure = account.getBoolean("imapSecure");
        boolean isOAuth = !"imap_password".equals(account.getString("authMode"));

        IMAPStore store = openStore(host, port, secure, email, secret, isOAuth);
        try {
            IMAPFolder folder = (IMAPFolder) store.getFolder(folderPath);
            folder.open(Folder.READ_WRITE);
            try {
                Message msg = folder.getMessageByUID(uid);
                if (msg == null) throw new IllegalStateException("Message introuvable.");
                Message[] target = new Message[] { msg };
                if (seen != null) {
                    folder.setFlags(target, new Flags(Flags.Flag.SEEN), seen);
                }
                if (flagged != null) {
                    folder.setFlags(target, new Flags(Flags.Flag.FLAGGED), flagged);
                }
                db.updateEmailFlags(account.getString("id"), folderPath, uid, seen, flagged);
            } finally {
                try { folder.close(false); } catch (Exception ignored) {}
            }
        } finally {
            try { store.close(); } catch (Exception ignored) {}
        }
    }

    public void deleteMessagePermanently(
        AndroidMailDatabase db,
        JSObject account,
        String secret,
        String folderPath,
        long uid
    ) throws Exception {
        String email = account.getString("email");
        String host = account.getString("imapHost");
        int port = account.getInt("imapPort");
        boolean secure = account.getBoolean("imapSecure");
        boolean isOAuth = !"imap_password".equals(account.getString("authMode"));

        IMAPStore store = openStore(host, port, secure, email, secret, isOAuth);
        try {
            IMAPFolder folder = (IMAPFolder) store.getFolder(folderPath);
            folder.open(Folder.READ_WRITE);
            try {
                Message msg = folder.getMessageByUID(uid);
                if (msg != null) {
                    folder.setFlags(new Message[] { msg }, new Flags(Flags.Flag.DELETED), true);
                }
            } finally {
                try { folder.close(true); } catch (Exception ignored) {}
            }
            db.removeMovedEmails(account.getString("id"), folderPath, Collections.singletonList(uid));
        } finally {
            try { store.close(); } catch (Exception ignored) {}
        }
    }

    public AttachmentBinary getAttachmentBinary(
        JSObject account,
        String secret,
        String folderPath,
        long uid,
        String attachmentId
    ) throws Exception {
        String email = account.getString("email");
        String host = account.getString("imapHost");
        int port = account.getInt("imapPort");
        boolean secure = account.getBoolean("imapSecure");
        boolean isOAuth = !"imap_password".equals(account.getString("authMode"));

        IMAPStore store = openStore(host, port, secure, email, secret, isOAuth);
        try {
            IMAPFolder folder = (IMAPFolder) store.getFolder(folderPath);
            folder.open(Folder.READ_ONLY);
            try {
                Message msg = folder.getMessageByUID(uid);
                if (msg == null) throw new IllegalStateException("Message introuvable.");
                ParsedBodyResult parsed = new ParsedBodyResult();
                collectPart(msg, parsed);
                for (AttachmentBinary ab : parsed.attachments) {
                    if (attachmentId.equals(ab.id)) return ab;
                }
                int idx = Integer.parseInt(attachmentId);
                if (idx >= 0 && idx < parsed.attachments.size()) {
                    return parsed.attachments.get(idx);
                }
                throw new IllegalStateException("Pièce jointe introuvable.");
            } finally {
                try { folder.close(false); } catch (Exception ignored) {}
            }
        } finally {
            try { store.close(); } catch (Exception ignored) {}
        }
    }

    private static class SmtpConfig {
        String host;
        int port;
        boolean secure;
    }

    private static SmtpConfig resolveSmtpConfig(JSObject account) {
        SmtpConfig cfg = new SmtpConfig();
        String explicitHost = account.optString("smtpHost", "").trim();
        int explicitPort = account.optInt("smtpPort", 0);
        boolean explicitSecure = account.optBoolean("smtpSecure", true);
        if (!explicitHost.isEmpty()) {
            cfg.host = explicitHost;
            cfg.port = explicitPort > 0 ? explicitPort : (explicitSecure ? 465 : 587);
            cfg.secure = account.has("smtpSecure") ? explicitSecure : (cfg.port == 465);
            return cfg;
        }
        String provider = account.optString("provider", "custom");
        switch (provider) {
            case "orange": cfg.host = "smtp.orange.fr"; cfg.port = 465; cfg.secure = true; break;
            case "gmail": cfg.host = "smtp.gmail.com"; cfg.port = 465; cfg.secure = true; break;
            case "microsoft": cfg.host = "smtp.office365.com"; cfg.port = 587; cfg.secure = false; break;
            case "free": cfg.host = "smtp.free.fr"; cfg.port = 465; cfg.secure = true; break;
            case "sfr": cfg.host = "smtp.sfr.fr"; cfg.port = 465; cfg.secure = true; break;
            case "laposte": cfg.host = "smtp.laposte.net"; cfg.port = 465; cfg.secure = true; break;
            case "ovh": cfg.host = "ssl0.ovh.net"; cfg.port = 465; cfg.secure = true; break;
            case "icloud": cfg.host = "smtp.mail.me.com"; cfg.port = 587; cfg.secure = false; break;
            case "yahoo": cfg.host = "smtp.mail.yahoo.com"; cfg.port = 465; cfg.secure = true; break;
            default: {
                String imapHost = account.optString("imapHost", "").trim();
                if (imapHost.toLowerCase(Locale.US).startsWith("imap.")) {
                    cfg.host = "smtp." + imapHost.substring(5);
                } else if (imapHost.toLowerCase(Locale.US).startsWith("pop.")) {
                    cfg.host = "smtp." + imapHost.substring(4);
                } else if (!imapHost.isEmpty()) {
                    cfg.host = imapHost;
                } else {
                    String em = account.optString("email", "");
                    int at = em.lastIndexOf('@');
                    cfg.host = at >= 0 ? ("smtp." + em.substring(at + 1).toLowerCase(Locale.US)) : "";
                }
                cfg.port = explicitPort > 0 ? explicitPort : 465;
                cfg.secure = true;
            }
        }
        return cfg;
    }

    public JSObject sendEmail(JSObject account, String secret, JSObject input) throws Exception {
        String email = account.getString("email");
        String label = account.optString("label", email);
        String provider = account.optString("provider", "custom");
        boolean isOAuth = !"imap_password".equals(account.optString("authMode"));
        SmtpConfig smtp = resolveSmtpConfig(account);
        if (smtp.host == null || smtp.host.isEmpty()) {
            throw new IllegalStateException("Serveur SMTP manquant pour ce compte.");
        }

        String toRaw = input.optString("to", "").trim();
        String ccRaw = input.optString("cc", "").trim();
        String bccRaw = input.optString("bcc", "").trim();
        if (toRaw.isEmpty()) {
            throw new IllegalArgumentException("Indique au moins un destinataire dans le champ À.");
        }

        String subject = input.optString("subject", "").trim();
        if (subject.isEmpty()) subject = "(Sans objet)";
        String textBody = input.optString("textBody", "");
        String inReplyTo = input.optString("inReplyTo", "").trim();
        String references = input.optString("references", "").trim();

        String proto = smtp.secure ? "smtps" : "smtp";
        Properties props = new Properties();
        props.put("mail." + proto + ".host", smtp.host);
        props.put("mail." + proto + ".port", String.valueOf(smtp.port));
        props.put("mail." + proto + ".auth", "true");
        props.put("mail." + proto + ".connectiontimeout", "20000");
        props.put("mail." + proto + ".timeout", "30000");
        if (smtp.secure) {
            props.put("mail.smtps.ssl.enable", "true");
            props.put("mail.smtps.ssl.checkserveridentity", "true");
        } else {
            props.put("mail.smtp.starttls.enable", "true");
            props.put("mail.smtp.starttls.required", "true");
            props.put("mail.smtp.ssl.checkserveridentity", "true");
        }
        if (isOAuth) {
            props.put("mail." + proto + ".auth.mechanisms", "XOAUTH2");
        }

        Session session = Session.getInstance(props);
        String domain = email.contains("@") ? email.substring(email.indexOf('@') + 1) : "sortbox.local";
        String msgId = "<" + UUID.randomUUID().toString() + "@" + domain + ">";

        MimeMessage message = new MimeMessage(session) {
            @Override
            protected void updateMessageID() throws MessagingException {
                setHeader("Message-ID", msgId);
            }
        };
        if (!label.isEmpty() && !label.equalsIgnoreCase(email)) {
            message.setFrom(new InternetAddress(email, label, "UTF-8"));
        } else {
            message.setFrom(new InternetAddress(email));
        }
        message.setRecipients(Message.RecipientType.TO, InternetAddress.parse(toRaw, false));
        if (!ccRaw.isEmpty()) {
            message.setRecipients(Message.RecipientType.CC, InternetAddress.parse(ccRaw, false));
        }
        if (!bccRaw.isEmpty()) {
            message.setRecipients(Message.RecipientType.BCC, InternetAddress.parse(bccRaw, false));
        }
        message.setSubject(subject, "UTF-8");
        message.setSentDate(new Date());
        if (!inReplyTo.isEmpty()) message.setHeader("In-Reply-To", inReplyTo);
        if (!references.isEmpty()) message.setHeader("References", references);

        org.json.JSONArray atts = input.optJSONArray("attachments");
        if (atts != null && atts.length() > 0) {
            MimeMultipart mp = new MimeMultipart("mixed");
            MimeBodyPart textPart = new MimeBodyPart();
            textPart.setText(textBody, "UTF-8");
            mp.addBodyPart(textPart);
            int totalBytes = 0;
            for (int i = 0; i < atts.length(); i++) {
                org.json.JSONObject a = atts.getJSONObject(i);
                String b64 = a.optString("contentBase64", "").replaceFirst("^data:[^;]+;base64,", "").trim();
                byte[] bytes = Base64.decode(b64, Base64.DEFAULT);
                totalBytes += bytes.length;
                if (totalBytes > 18 * 1024 * 1024) {
                    throw new IllegalArgumentException("Taille totale des pièces jointes limitée à 18 Mo.");
                }
                MimeBodyPart attPart = new MimeBodyPart();
                String ct = a.optString("contentType", "application/octet-stream");
                if (ct.isEmpty()) ct = "application/octet-stream";
                attPart.setDataHandler(new DataHandler(new ByteArrayDataSource(bytes, ct)));
                attPart.setFileName(MimeUtility.encodeText(a.optString("filename", "piece-jointe"), "UTF-8", null));
                mp.addBodyPart(attPart);
            }
            message.setContent(mp);
        } else {
            message.setText(textBody, "UTF-8");
        }
        message.saveChanges();

        try (Transport transport = session.getTransport(proto)) {
            transport.connect(smtp.host, smtp.port, email, secret);
            transport.sendMessage(message, message.getAllRecipients());
        } catch (Exception err) {
            String msg = err.getMessage() != null ? err.getMessage() : err.toString();
            if (isOAuth && msg.toLowerCase(Locale.US).matches(".*(535|5\\.7\\.|auth|xoauth2|scope).*")) {
                throw new IllegalStateException(
                    "L'envoi SMTP Microsoft nécessite de ré-autoriser l'accès « Envoi SMTP » : ouvre « Gérer mes comptes » → Modifier ce compte Outlook → Reconnecter avec Microsoft."
                );
            }
            throw new IllegalStateException("Échec d'envoi SMTP (" + smtp.host + ":" + smtp.port + ") : " + msg, err);
        }

        boolean appendedToSent = false;
        if (!"gmail".equals(provider) && !"microsoft".equals(provider)) {
            try {
                IMAPStore store = openStore(
                    account.getString("imapHost"),
                    account.getInt("imapPort"),
                    account.getBoolean("imapSecure"),
                    email, secret, isOAuth
                );
                try {
                    Folder[] listed = store.getDefaultFolder().list("*");
                    List<IMAPFolder> imapFolders = new ArrayList<>();
                    for (Folder f : listed) {
                        if (f instanceof IMAPFolder && !isNoselect((IMAPFolder) f)) imapFolders.add((IMAPFolder) f);
                    }
                    IMAPFolder sent = findSpecialOrByNames(imapFolders, "\\Sent", Arrays.asList(
                        "sent", "sent items", "sent messages", "envoyés", "éléments envoyés",
                        "inbox.sent", "inbox/sent", "[gmail]/messages envoyés", "[gmail]/sent mail"
                    ));
                    if (sent != null) {
                        message.setFlag(Flags.Flag.SEEN, true);
                        sent.appendMessages(new Message[] { message });
                        appendedToSent = true;
                    }
                } finally {
                    try { store.close(); } catch (Exception ignored) {}
                }
            } catch (Exception ignored) {}
        }

        JSObject out = new JSObject();
        out.put("ok", true);
        out.put("messageId", msgId);
        out.put("appendedToSent", appendedToSent);
        return out;
    }
}
