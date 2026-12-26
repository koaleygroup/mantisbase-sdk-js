const helper = require("./helper");

var lastHook = { entity: "", id: "", action: "" };

app.router().addRoute("GET", "/api/v1/custom/health", function (req, res) {
    res.json(200, { status: "ok", source: "script" });
});

app.router().addRoute("GET", "/api/v1/custom/settings-count", function (req, res) {
    var db = app.db();
    var row = db.query("SELECT COUNT(*) AS cnt FROM mb_store");
    var count = row && row.cnt !== undefined ? row.cnt : 0;
    res.json(200, { settings_count: count });
});

app.router().get("/api/v1/custom/ping", function (req, res) {
    res.json(200, { status: "ok", source: "script", method: "get" });
});

app.router().post("/api/v1/custom/echo", function (req, res) {
    res.json(200, {
        status: "ok",
        source: "script",
        method: req.method,
        path: req.path,
        body: req.body
    });
});

app.router().redirect("/api/v1/custom/health-old", "/api/v1/custom/health");

app.router().get("/api/v1/custom/protected", function (req, res) {
    res.json(200, { status: "ok", protected: true });
}, middlewares.requireAdminAuth());

app.router().get("/api/v1/custom/last-hook", function (req, res) {
    res.json(200, { prefix: helper.markerPrefix(), hook: lastHook });
});

function onRecordCreated(entity, recordId) {
    lastHook = { entity: entity, id: recordId, action: "create" };
}

function onRecordUpdated(entity, recordId) {
    lastHook = { entity: entity, id: recordId, action: "update" };
}

console.log("MantisBase SDK integration scripts loaded");
