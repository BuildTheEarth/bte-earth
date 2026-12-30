repositories {
    maven("https://repo.papermc.io/repository/maven-public/")
    maven("https://repo.essentialsx.net/releases/") { content { includeGroup("net.essentialsx") } }
}

dependencies {
    implementation(project(":sync"))
    compileOnly(libs.paper.api)
    compileOnly(libs.essentialsx) { isTransitive = false }
    testImplementation(libs.paper.api.test)
    testImplementation(libs.mockbukkit)
}

tasks.named<JavaCompile>("compileJava") { options.release = 21 }

// Releases set the version with -Pversion, see .github/workflows/release.yml
val pluginVersion = if (version == Project.DEFAULT_VERSION) "dev" else version.toString()

tasks.named<ProcessResources>("processResources") {
    inputs.property("version", pluginVersion)
    filesMatching("plugin.yml") { expand("version" to pluginVersion) }
}

// One file for teams to drop into their plugins folder.
tasks.named<Jar>("jar") {
    archiveFileName = "BteEarth.jar"
    dependsOn(":sync:jar")
    from({ configurations.runtimeClasspath.get().filter { it.name.endsWith(".jar") }.map { zipTree(it) } })
    duplicatesStrategy = DuplicatesStrategy.EXCLUDE
}
