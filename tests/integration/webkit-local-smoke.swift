import AppKit
import WebKit
import Foundation

// Isolated background WebKit; no Safari profile or visible window.
final class Runner: NSObject, WKNavigationDelegate {
    let app = NSApplication.shared
    let view: WKWebView
    let started = Date()
    var phase = 0
    var deadline = Date().addingTimeInterval(35)
    var busy = false
    var reportedLocal = false
    var blobFailure: String?
    init(url: URL) {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        view = WKWebView(frame: NSRect(x: 0, y: 0, width: 1280, height: 800), configuration: config)
        super.init()
        app.setActivationPolicy(.prohibited)
        view.navigationDelegate = self
        view.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData))
        Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in self?.tick() }
    }
    func fail(_ message: String) -> Never { fputs("FAIL: \(message)\n", stderr); exit(1) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { fail("navigation: \(error.localizedDescription)") }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { fail("navigation: \(error.localizedDescription)") }
    func tick() {
        if Date() > deadline { fail("timeout in phase \(phase)") }
        if busy { return }
        let script: String
        switch phase {
        case 0:
            script = "(() => {const b=document.querySelector('.continue-info .primary-button'); if(!b)return false;b.click();return true})()"
        case 1:
            if Date().timeIntervalSince(started) < 5 { return }
            script = """
            (() => {const n=document.querySelector('.notes-card > textarea'),p=document.querySelector('.page-input input');if(!n||!p)return false;
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(n,'isolated WebKit note');n.dispatchEvent(new Event('input',{bubbles:true}));
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(p,'17');p.dispatchEvent(new Event('input',{bubbles:true}));return true})()
            """
        case 2:
            script = """
            (() => {const n=document.querySelector('.notes-card > textarea'),p=document.querySelector('.page-input input');if(n?.value!=='isolated WebKit note'||p?.value!=='17')return false;return new Promise(r=>setTimeout(()=>r(true),1200))})()
            """
        case 3:
            view.reload();phase=4;return
        case 4:
            script = "(() => {const b=document.querySelector('.continue-info .primary-button');if(!b)return false;b.click();return true})()"
        case 5:
            script = "document.querySelector('.notes-card > textarea')?.value==='isolated WebKit note' && document.querySelector('.page-input input')?.value==='17'"
        case 6:
            if !reportedLocal { reportedLocal=true; fputs("PASS: isolated WKWebView note and PDF page persisted after reload.\n",stderr) }
            script = """
            (async()=>{try{const blob=await (await fetch('/examples/unit-03-reading.pdf')).blob(),bytes=await blob.arrayBuffer();const db=await new Promise((resolve,reject)=>{const req=indexedDB.open('els-isolated-blob-probe',1);req.onupgradeneeded=()=>req.result.createObjectStore('items',{keyPath:'id'});req.onerror=()=>reject(req.error);req.onsuccess=()=>resolve(req.result)});const write=value=>new Promise(resolve=>{const tx=db.transaction('items','readwrite'),put=tx.objectStore('items').put(value);let error='unknown';put.onerror=()=>{error=put.error?.name+' '+put.error?.message};tx.oncomplete=()=>resolve('OK');tx.onabort=()=>resolve(error)});const blobResult=await write({id:'blob',blob});if(blobResult==='OK'){db.close();return 'BLOB_OK'}const byteResult=await write({id:'bytes',bytes});if(byteResult!=='OK'){db.close();return 'Blob: '+blobResult+'; ArrayBuffer: '+byteResult}const restored=await new Promise((resolve,reject)=>{const tx=db.transaction('items','readonly'),get=tx.objectStore('items').get('bytes');get.onsuccess=()=>resolve(get.result.bytes);get.onerror=()=>reject(get.error)});const a=new Uint8Array(bytes),b=new Uint8Array(restored),exact=a.length===b.length&&a.every((v,i)=>v===b[i]);const objectURL=URL.createObjectURL(new Blob([restored],{type:'application/pdf'}));let objectOK=false;try{const got=new Uint8Array(await (await fetch(objectURL)).arrayBuffer());objectOK=got.length===a.length&&a.every((v,i)=>v===got[i])}finally{URL.revokeObjectURL(objectURL)}const medium=new Uint8Array(8*1024*1024);for(let i=0;i<medium.length;i++)medium[i]=(i*31)%251;const start=performance.now(),mediumWrite=await write({id:'medium',bytes:medium.buffer});let mediumOK=false;if(mediumWrite==='OK'){const saved=await new Promise((resolve,reject)=>{const tx=db.transaction('items','readonly'),get=tx.objectStore('items').get('medium');get.onsuccess=()=>resolve(get.result.bytes);get.onerror=()=>reject(get.error)});const c=new Uint8Array(saved);mediumOK=c.length===medium.length&&medium.every((v,i)=>v===c[i])}const elapsed=Math.round(performance.now()-start);db.close();return 'Blob: '+blobResult+'; PDF ArrayBuffer exact: '+exact+'; Blob URL exact: '+objectOK+'; 8 MiB ArrayBuffer exact: '+mediumOK+' ('+elapsed+' ms)'}catch(e){return 'probe: '+e.message}})()
            """
        case 7:
            script = """
            (() => {const row=[...document.querySelectorAll('.resource-row')].find(x=>x.textContent.includes('Reading practice.pdf'));const b=row&&[...row.querySelectorAll('button')].find(x=>x.textContent.includes('打开阅读'));if(!b)return false;b.click();return true})()
            """
        case 8:
            script = "document.querySelector('.pdf-page-area canvas')?.getAttribute('data-rendered-page') === '1'"
        default:
            if let reason = blobFailure { print("PASS: app rendered the PDF using fallback; direct Blob probe: \(reason)") }
            else { print("PASS: isolated WKWebView rendered the sample PDF with native Blob storage.") }
            exit(0)
        }
        busy = true
        view.callAsyncJavaScript("return await (" + script + ");", arguments: [:], in: nil, in: .page) { [weak self] result in
            guard let self = self else { return }
            self.busy = false
            switch result {
            case .success(let value):
                if self.phase == 6, let status = value as? String {
                    if status == "BLOB_OK" { self.phase += 1 }
                    else { self.blobFailure = status; self.phase += 1 }
                } else if (value as? Bool) == true { self.phase += 1 }
            case .failure(let error): self.fail("JavaScript: \(error.localizedDescription)")
            }
        }
    }
}
let testURL = URL(string: ProcessInfo.processInfo.environment["ELS_TEST_WEBKIT_URL"] ?? "http://127.0.0.1:5195/")!
guard testURL.scheme == "http", ["127.0.0.1", "localhost"].contains(testURL.host ?? "") else { fatalError("Test URL must be loopback HTTP") }
let runner = Runner(url: testURL)
runner.app.run()
