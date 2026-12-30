plugins { application }

application {
    mainClass = "net.buildtheearth.earth.testworld.Main"
    applicationDefaultJvmArgs = listOf("-Xmx4g", "-Djava.awt.headless=true")
}

dependencies {
    implementation(project(":projection"))
    implementation(project(":sync"))
    implementation(libs.gson)
}
