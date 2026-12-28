repositories {
    maven("https://repo.papermc.io/repository/maven-public/")
    maven("https://repo.essentialsx.net/releases/") { content { includeGroup("net.essentialsx") } }
}

dependencies {
    implementation(project(":sync"))
    compileOnly("io.papermc.paper:paper-api:1.21.8-R0.1-SNAPSHOT")
    compileOnly("net.essentialsx:EssentialsX:2.21.2") { isTransitive = false }
    testImplementation("io.papermc.paper:paper-api:1.21.11-R0.1-SNAPSHOT")
    testImplementation("org.mockbukkit.mockbukkit:mockbukkit-v1.21:4.116.3")
}

tasks.named<JavaCompile>("compileJava") { options.release = 21 }

// One file for teams to drop into their plugins folder.
tasks.named<Jar>("jar") {
    archiveFileName = "BteEarth.jar"
    dependsOn(":sync:jar")
    from({ configurations.runtimeClasspath.get().filter { it.name.endsWith(".jar") }.map { zipTree(it) } })
    duplicatesStrategy = DuplicatesStrategy.EXCLUDE
}
