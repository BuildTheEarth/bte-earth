subprojects {
    apply(plugin = "java-library")
    group = "net.bteearth"

    repositories {
        mavenCentral()
        maven("https://repo.bluecolored.de/releases")
    }
    extensions.configure<JavaPluginExtension> {
        toolchain.languageVersion = JavaLanguageVersion.of(25)
    }
    dependencies {
        "testImplementation"(platform("org.junit:junit-bom:6.1.3"))
        "testImplementation"("org.junit.jupiter:junit-jupiter")
        "testRuntimeOnly"("org.junit.platform:junit-platform-launcher")
    }
    tasks.withType<JavaCompile> { options.encoding = "UTF-8" }
    tasks.withType<Test> { useJUnitPlatform() }
}
