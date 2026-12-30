plugins { application }

application {
    mainClass = "net.buildtheearth.earth.converter.Main"
    applicationDefaultJvmArgs = listOf("-Xmx6g", "-Djava.awt.headless=true")
}

dependencies {
    implementation(project(":projection"))
    implementation(project(":store"))
    implementation(libs.bluemap.core)
    implementation(libs.bluemap.api)
    testImplementation(project(":testworld"))
    testImplementation(project(":receiver"))
}
