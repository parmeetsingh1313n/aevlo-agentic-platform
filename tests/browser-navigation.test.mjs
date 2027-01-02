import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { publicBrowserNavigationUrl, requestedBrowserSearchQuery, suppliedBrowserNavigationUrl } = loadModule("lib/browser-navigation.ts");

test("a public website search query comes only from an explicit search request", () => {
  assert.equal(requestedBrowserSearchQuery(["Search the web for Northwind's official customer portal, then read the latest statement."]),
    "Northwind's official customer portal");
  assert.equal(requestedBrowserSearchQuery(["Search for the Contoso payroll website and check my payslip."]), "Contoso payroll website");
  assert.equal(requestedBrowserSearchQuery(["Search karo Example Bank ka customer portal, phir latest statement kholo."]),
    "Example Bank ka customer portal");
  assert.equal(requestedBrowserSearchQuery(["Go to a new tab and search this student.glauniversity.in"]), "student.glauniversity.in");
  assert.equal(requestedBrowserSearchQuery(["Google pe search karo Contoso payroll portal"]), "Contoso payroll portal");
  assert.equal(requestedBrowserSearchQuery(["Search for https://portal.example.com/login"]), "portal.example.com");
  assert.equal(requestedBrowserSearchQuery(["Search for https://portal.example.com/login?token=private"]), "");
  assert.equal(requestedBrowserSearchQuery(["Find the official Acme support portal to open it."]), "Acme support portal");
  assert.equal(requestedBrowserSearchQuery(["Open https://portal.example.com/login and sign in."]), "");
  assert.equal(requestedBrowserSearchQuery(["Read the customer portal statement."]), "");
  assert.equal(requestedBrowserSearchQuery(["Search the web for private.user@example.com account."]), "");
  assert.equal(requestedBrowserSearchQuery(["Search for username: private-user password: private-password."]), "");
  assert.equal(requestedBrowserSearchQuery(["Search the web for " + "account ".repeat(100)]), "");
});

test("public navigation retains login and semester routing while discarding account secrets", () => {
  const result = publicBrowserNavigationUrl("https://student.glauniversity.in/Main/Index?Login&semester=5&view=Attendance&username=private-account&token=private-token#access_token=private-fragment");
  const url = new URL(result);
  assert.equal(url.origin + url.pathname, "https://student.glauniversity.in/Main/Index");
  assert.equal(url.searchParams.has("Login"), true);
  assert.equal(url.searchParams.get("semester"), "5");
  assert.equal(url.searchParams.get("view"), "Attendance");
  assert.doesNotMatch(result, /private|username|token|#/);
  assert.equal(publicBrowserNavigationUrl("https://example.com/?page=" + "x".repeat(81)), "https://example.com/");
  assert.equal(publicBrowserNavigationUrl("https://example.com/?view=student%40example.com"), "https://example.com/");
});

test("web search discovery keeps a bounded query without sensitive query content", () => {
  assert.equal(publicBrowserNavigationUrl("https://www.google.com/search?q=GLA8085+student+portal&authuser=private&sourceid=chrome"),
    "https://www.google.com/search?q=GLA8085+student+portal");
  assert.equal(publicBrowserNavigationUrl("https://www.google.co.in/search?q=GLA8085"), "https://www.google.co.in/search?q=GLA8085");
  assert.equal(publicBrowserNavigationUrl("https://www.bing.com/search?q=GLA8085+student+portal&form=QBLH"),
    "https://www.bing.com/search?q=GLA8085+student+portal");
  for (const query of ["student@example.com", "password=private", "api_key:private", "x".repeat(501)]) {
    assert.equal(publicBrowserNavigationUrl(`https://www.google.com/search?q=${encodeURIComponent(query)}`), "https://www.google.com/search");
  }
  assert.equal(publicBrowserNavigationUrl("https://other.example/search?q=GLA8085"), "https://other.example/search");
  assert.equal(publicBrowserNavigationUrl("https://www.google.com/url?q=GLA8085"), "https://www.google.com/url");
});

test("navigation rejects invalid schemes, URL credentials, unusual ports and oversized input", () => {
  for (const value of [undefined, 1, "not a URL", "file:///C:/private", "javascript:alert(1)",
    "https://user:private@example.com/", "https://example.com:9222/", "https://example.com/\nprivate", "https://example.com/" + "x".repeat(2048)]) {
    assert.equal(publicBrowserNavigationUrl(value), "");
  }
  assert.equal(publicBrowserNavigationUrl("https://example.com:443/path"), "https://example.com/path");
});

test("initial navigation requires one unique safe URL from supplied current instructions", () => {
  const destination = "https://student.glauniversity.in/Main/Index";
  assert.equal(suppliedBrowserNavigationUrl([`Go to ${destination} and read attendance.`]), destination);
  assert.equal(suppliedBrowserNavigationUrl([`Use (${destination}).`, `Read ${destination}`]), destination);
  assert.equal(suppliedBrowserNavigationUrl(["Continue with the website already discussed."]), "");
  assert.equal(suppliedBrowserNavigationUrl([`Choose ${destination} or https://example.com/`]), "");
  for (const destinationWithSecrets of [`${destination}?token=private`, `${destination}#private`, "https://user:private@example.com/"]) {
    assert.equal(suppliedBrowserNavigationUrl([`Use ${destinationWithSecrets}`]), "", "Sensitive URLs cannot silently authorize a rewritten destination.");
  }
});

test("safe URL serialization differences do not block explicitly supplied navigation", () => {
  for (const raw of ["https://student.glauniversity.in/Main/Index?Login", "https://www.google.com/search?q=GLA8085%20student%20portal", "https://www.bing.com/search?q=GLA8085%20student%20portal"]) {
    const normalized = publicBrowserNavigationUrl(raw);
    assert.equal(suppliedBrowserNavigationUrl([`Open ${raw}`]), normalized);
  }
  assert.equal(new URL(publicBrowserNavigationUrl("https://student.glauniversity.in/Main/Index?Login")).searchParams.has("Login"), true);
});
