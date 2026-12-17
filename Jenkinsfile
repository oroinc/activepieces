pipeline {
    agent {
        label 'docker1p'
    }

    options {
        buildDiscarder(logRotator(artifactDaysToKeepStr: '', artifactNumToKeepStr: '50', daysToKeepStr: '14', numToKeepStr: '50'))
        timeout(time: 30, unit: 'MINUTES')
        ansiColor('xterm')
        timestamps()
        disableConcurrentBuilds(abortPrevious: true)
    }

    environment {
        ORO_PROJECT = 'ocir.eu-frankfurt-1.oci.oraclecloud.com/frecfpcrj6gd/oro-product-development/'
        ORO_AP_IMAGE = "${ORO_PROJECT}activepieces"
        // "true" when osv-scanner.toml holds the reviewed baseline: an unreviewed finding then
        // marks branch builds unstable and fails *-patched tag builds. "false" only reports.
        SCAN_ENFORCE = 'false'
        JQ_IMAGE = 'ghcr.io/jqlang/jq:1.8.1@sha256:4f34c6d23f4b1372ac789752cc955dc67c2ae177eb1b5860b75cdc5091ce6f91'
    }

    stages {
        stage('Build') {
            steps {
                script {
                    env.ORO_AP_IMAGE_TAG = env.BUILD_TAG
                        .toLowerCase()
                        .replaceAll('%2F', '-')
                        .replaceAll('[^a-z0-9._-]', '-')
                        .replaceAll('-+', '-')
                        .take(128)
                }
                withCredentials([usernamePassword(credentialsId: 'ocir.eu-frankfurt-1.oci.oraclecloud.com', usernameVariable: 'ORO_REGISTRY_CREDS_USR', passwordVariable: 'ORO_REGISTRY_CREDS_PSW')]) {
                    sh label: 'docker login ocir.eu-frankfurt-1.oci.oraclecloud.com', script: 'echo $ORO_REGISTRY_CREDS_PSW | docker login -u $ORO_REGISTRY_CREDS_USR --password-stdin ocir.eu-frankfurt-1.oci.oraclecloud.com'
                }
                script {
                    // A patched release moves "latest" only when its version is not lower than the one "latest" holds
                    env.PROMOTE_LATEST = 'false'
                    if (env.TAG_NAME?.endsWith('-patched')) {
                        env.PROMOTE_LATEST = sh(label: 'compare with the latest image version', returnStdout: true, script: '''
                            current=$(docker buildx imagetools inspect "$ORO_AP_IMAGE:latest" --format '{{json .Image}}' 2>/dev/null | sed -n 's/.*"org.opencontainers.image.version": *"\\([^"]*\\)".*/\\1/p' | head -1)
                            new=${TAG_NAME%-patched}
                            old=${current%-patched}
                            if [ -z "$old" ] || [ "$(printf '%s\\n%s\\n' "$old" "$new" | sort -V | tail -1)" = "$new" ]; then echo true; else echo false; fi
                        ''').trim()
                    }
                }
                // Only the build tag is pushed here. The other tags move in "Publish", after the scan.
                // The outputs go to builds/, which .dockerignore keeps out of the Docker build context.
                sh label: 'build and push the build tag', script: '''
                    printenv | sort
                    rm -rf builds && mkdir builds
                    if command -v jq >/dev/null 2>&1; then JQ=jq; else JQ="docker run --rm -i $JQ_IMAGE"; fi
                    docker buildx bake -f docker-bake.hcl --print
                    docker buildx bake -f docker-bake.hcl --print \
                        | $JQ -r --arg build "$ORO_AP_IMAGE:$ORO_AP_IMAGE_TAG" '.target.runtime.tags[] | select(. != $build)' \
                        > builds/release-tags.txt
                    docker buildx bake -f docker-bake.hcl --progress=plain --push \
                        --set "runtime.tags=$ORO_AP_IMAGE:$ORO_AP_IMAGE_TAG" \
                        --metadata-file builds/build-metadata.json
                    $JQ -r '.runtime["containerimage.digest"]' < builds/build-metadata.json > builds/image-digest.txt
                '''
                script {
                    env.ORO_AP_IMAGE_DIGEST = readFile('builds/image-digest.txt').trim()
                    if (!(env.ORO_AP_IMAGE_DIGEST ==~ /sha256:[0-9a-f]{64}/)) {
                        error("No image digest in builds/build-metadata.json: '${env.ORO_AP_IMAGE_DIGEST}'")
                    }
                }
            }
        }

        stage('Scan') {
            steps {
                script {
                    def status = sh(label: 'scan the image dependencies', returnStatus: true, script: '''
                        scripts/scan-image.oro.sh "$ORO_AP_IMAGE@$ORO_AP_IMAGE_DIGEST" builds/scan osv-scanner.toml
                    ''')
                    archiveArtifacts artifacts: 'builds/scan/**', allowEmptyArchive: true
                    if (status != 0) {
                        def message = status == 1
                            ? 'The dependency scan found vulnerabilities that osv-scanner.toml does not cover'
                            : "The dependency scan failed with exit code ${status}"
                        if (env.SCAN_ENFORCE != 'true') {
                            echo "${message}. SCAN_ENFORCE is off, so the build continues."
                        } else if (env.TAG_NAME?.endsWith('-patched')) {
                            error(message)
                        } else {
                            unstable(message)
                        }
                    }
                }
            }
        }

        stage('Publish') {
            steps {
                sh label: 'add the release tags to the scanned image', script: '''
                    while read -r tag; do
                        [ -n "$tag" ] || continue
                        docker buildx imagetools create --tag "$tag" "$ORO_AP_IMAGE@$ORO_AP_IMAGE_DIGEST"
                    done < builds/release-tags.txt
                '''
            }
        }
    }

    post {
        always {
            sh label: 'remove the scanned image', script: '''
                if [ -n "${ORO_AP_IMAGE_DIGEST:-}" ]; then docker image rm "$ORO_AP_IMAGE@$ORO_AP_IMAGE_DIGEST" || true; fi
            '''
            sh label: 'docker logout ocir.eu-frankfurt-1.oci.oraclecloud.com', script: '''
                docker logout ocir.eu-frankfurt-1.oci.oraclecloud.com || true
            '''
        }
    }
}
