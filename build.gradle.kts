plugins {
    alias(libs.plugins.spotless)
}

repositories { mavenCentral() }

val catalog = the<VersionCatalogsExtension>().named("libs")

subprojects {
    apply(plugin = "java-library")
    group = "net.buildtheearth.earth"

    repositories {
        mavenCentral()
        maven("https://repo.bluecolored.de/releases") { content { includeGroupAndSubgroups("de.bluecolored") } }
    }
    extensions.configure<JavaPluginExtension> {
        toolchain.languageVersion = JavaLanguageVersion.of(25)
    }
    dependencies {
        "testImplementation"(platform(catalog.findLibrary("junit-bom").get()))
        "testImplementation"(catalog.findLibrary("junit-jupiter").get())
        "testRuntimeOnly"(catalog.findLibrary("junit-launcher").get())
    }
    tasks.withType<JavaCompile> { options.encoding = "UTF-8" }
    tasks.withType<Test> { useJUnitPlatform() }
}

spotless {
    java {
        target("apps/*/src/**/*.java", "packages/*/src/**/*.java", "tools/testworld/src/**/*.java")
        // copied from Terra++
        targetExclude("packages/projection/src/main/java/**/*Dy*maxionProjection.java", "packages/projection/src/main/java/**/MathUtils.java")
        palantirJavaFormat(libs.versions.palantir.get())
        removeUnusedImports()
        formatAnnotations()
    }
}
