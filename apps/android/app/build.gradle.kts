plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}
android {
    namespace = "dev.readerrs.app"
    compileSdk = 36
    defaultConfig {
        applicationId = "dev.readerrs.app"
        minSdk = 26
        targetSdk = 35
        versionCode = 341
        versionName = "0.255.103"
    }
    sourceSets["main"].assets.srcDir(layout.buildDirectory.dir("generated/offlineAssets"))
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

val offlineAssets = tasks.register<Sync>("prepareOfflineAssets") {
    into(layout.buildDirectory.dir("generated/offlineAssets/offline"))
    from(rootProject.file("../../web/reading-room.webp"))
    from(rootProject.file("../../web/media-time.js"))
    from(rootProject.file("../../web/comic.js"))
    from(rootProject.file("../../web/comic-strip.js"))
    from(rootProject.file("../../web/comic.css"))
    from(rootProject.file("../../web/pdf-layout.js"))
    from(rootProject.file("../../web/pdf-figures.js"))
    from(rootProject.file("../../web/pdf-reader.js"))
    from(rootProject.file("../../web/pdf-reader.css"))
    val pdf = rootProject.file("../../components/pdf/node_modules/pdfjs-dist")
    inputs.file(pdf.resolve("legacy/build/pdf.min.mjs"))
    from(pdf.resolve("legacy/build")) { include("pdf.min.mjs", "pdf.worker.min.mjs"); into("pdfjs/6.5.438/lib") }
    from(pdf) { include("cmaps/*", "iccs/*", "wasm/*", "standard_fonts/*", "LICENSE"); into("pdfjs/6.5.438") }
    from(rootProject.file("../../web/edition.js"))
    from(rootProject.file("../../web/notebook.css"))
    from(rootProject.file("../../web/offline")) { exclude("worker.js") }
    from(rootProject.file("../../web/vendor/js-sha256/sha256.js"))
    from(rootProject.file("../../web/vendor/js-sha256/LICENSE.txt")) { rename { "sha256-LICENSE.txt" } }
}
tasks.named("preBuild") { dependsOn(offlineAssets) }

dependencies {
    implementation("androidx.media3:media3-exoplayer:1.11.1")
    implementation("androidx.media3:media3-session:1.11.1")
}
