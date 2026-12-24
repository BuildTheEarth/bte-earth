plugins { application }

application {
    mainClass = "net.bteearth.worker.Main"
    applicationDefaultJvmArgs = listOf("-Xmx6g", "-Djava.awt.headless=true")
}

dependencies {
    implementation(project(":projection"))
    implementation(project(":store"))
    implementation("de.bluecolored:bluemap-core:5.31")
    implementation("de.bluecolored:bluemap-api:2.8.4")
    testImplementation(project(":testworld"))
    testImplementation(project(":ingest"))
}
