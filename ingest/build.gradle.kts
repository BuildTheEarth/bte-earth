plugins { application }

application {
    mainClass = "net.bteearth.ingest.Main"
    applicationDefaultJvmArgs = listOf("-Xmx2g")
}

dependencies {
    implementation(project(":store"))
}
